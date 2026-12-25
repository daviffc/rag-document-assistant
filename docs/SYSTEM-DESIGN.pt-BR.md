# rag-document-assistant: system design (pt-BR)

Resumo técnico do projeto, em português. Descreve o código da `main` (commit `51870b1`). Os termos
técnicos estão explicados no [glossário](#13-glossário), no fim.

## 1. O problema

Uma empresa tem manuais, planilhas de peças e procedimentos em PDF, DOCX e XLSX. Quem precisa de uma
informação ("quando trocar o óleo do compressor?") abre arquivo por arquivo. Um chatbot genérico
responde rápido, mas pode inventar um valor, e numa manutenção um valor inventado custa caro.

Este projeto é uma API HTTP que:

1. recebe documentos, extrai o texto e o divide em pedaços citáveis;
2. responde perguntas usando **só** esses pedaços;
3. devolve, em toda resposta, de onde veio cada informação (arquivo, página ou aba, posição do trecho);
4. quando os documentos não têm a resposta, **recusa** em vez de adivinhar.

O corpus de exemplo em [`data/corpus/`](../data/corpus/) são seis manuais de equipamentos inventados
(2 PDF, 2 DOCX, 2 XLSX). Nenhum dado é real.

## 2. Arquitetura

```mermaid
flowchart LR
  client[Cliente HTTP] -->|API key| auth[auth.ts: chave + limite de taxa]
  auth --> routes[routes.ts]
  routes -->|upload| service[documents/service.ts: addDocument]
  service --> ingest[ingest/: parsers + chunker]
  service -->|embed document| provider
  service --> store[(documents/store.ts: PostgreSQL + pgvector)]
  routes -->|pergunta| answer[answer/answer.ts: answerQuestion]
  answer --> retriever[Retriever: pgvector, opcionalmente + reranker]
  retriever -->|embed query| provider
  retriever --> store
  answer -->|draftAnswer| provider[AiProvider: fake ou Gemini]
  provider -.->|só com AI_PROVIDER=gemini| gemini[(Gemini API)]
```

É um processo só (Node.js), com um banco (PostgreSQL com a extensão pgvector) e, opcionalmente, uma
API externa (Gemini). Cada caixa é um módulo em `src/`:

| Pasta | Responsabilidade |
| --- | --- |
| `src/server.ts` | Ponto de entrada: lê a configuração, abre o pool do banco, roda as migrações, sobe o Fastify e trata `SIGINT`/`SIGTERM`. |
| `src/app.ts` | `buildApp()`: monta o Fastify sem abrir porta (os testes usam `app.inject()`). Health checks, `/metrics`, correlation id, autenticação e rotas. |
| `src/config.ts` | Variáveis de ambiente validadas com Zod. Configuração inválida derruba o processo na partida, com a lista de problemas. |
| `src/http/` | `auth.ts` (chave de API e limite por chave) e `routes.ts` (rotas, validação e o formato único de erro). |
| `src/ingest/` | Arquivo → texto por página/aba/corpo → chunks com localização exata. |
| `src/ai/` | A interface `AiProvider` e as duas implementações: `FakeAiProvider` (determinístico, sem rede) e `GeminiAiProvider` (REST com `fetch`). |
| `src/answer/` | Recuperar, pedir o rascunho ao modelo e verificar as citações. |
| `src/retrieval/` | BM25, índice vetorial em memória (referência para testes e eval) e o reranker léxico. |
| `src/db/` e `src/documents/` | Cliente SQL, migrações, índice HNSW e o `DocumentStore`. |
| `src/observability/` | Métricas Prometheus e o correlation id. |
| `src/eval/` e `eval/` | Avaliação de recuperação (offline, roda no CI) e avaliação com LLM (só com chave do Gemini). |

A regra que organiza o código: **nenhum módulo fala com o Gemini diretamente**. Tudo passa por
`AiProvider` (`src/ai/types.ts`). Por isso o provedor falso substitui o real nos testes e no CI, e o
resto do código não muda.

## 3. Fluxo de upload (`POST /documents`)

1. **Autenticação** (`registerAuth`, `src/http/auth.ts`), no hook `onRequest`, antes de ler o corpo.
   Sem chave válida: `401`, e o arquivo nem é lido.
2. **Limite de taxa** por chave (`@fastify/rate-limit`). Passou do limite: `429` com `Retry-After`.
3. **Recebimento** (`routes.ts`): `@fastify/multipart` aceita um arquivo só, no campo `file`, até
   `MAX_UPLOAD_MB`. Acima disso, `file.toBuffer()` lança `FST_REQ_FILE_TOO_LARGE` e o cliente
   recebe `413`. `cleanFilename()` tira o caminho que alguns navegadores mandam e os caracteres de
   controle.
4. **Hash primeiro** (`addDocument`, `src/documents/service.ts`): calcula o SHA-256 do arquivo e
   procura `(sha256, modelo de embedding)` no banco. Se já existe, devolve o documento existente com
   `200` e `"duplicate": true`, **sem** parsear nem chamar a IA.
5. **Parse** (`parseDocument`, `src/ingest/parsers.ts`): a extensão escolhe o formato e os primeiros
   bytes confirmam (`%PDF-` para PDF, cabeçalho ZIP para DOCX/XLSX). PDF vira um segmento por página,
   DOCX um segmento só (DOCX não tem página fixa), XLSX um segmento por aba, com cada linha escrita
   como `Cabeçalho: valor; ...` para fazer sentido sozinha.
6. **Chunking** (`chunkSegments`, `src/ingest/chunker.ts`): corta em parágrafos, depois em frases, e
   só corta no meio de uma frase se ela sozinha passar do limite. Padrão: 600 tokens, com 60 de
   sobreposição. Um chunk nunca atravessa página ou aba, então a localização dele é exata.
7. **Embeddings**: `provider.embed(textos, 'document')`. O Gemini manda até 100 textos por chamada.
8. **Gravação** (`DocumentStore.insert`): o documento e todos os chunks numa transação só, com
   `INSERT` de várias linhas em lotes de 500. Se falhar no meio, nada fica gravado.
9. **Resposta**: `201` com o resumo do documento. O log registra id, formato e número de chunks.

## 4. Fluxo de pergunta (`POST /questions`)

1. Autenticação e limite de taxa, como acima.
2. **Validação** por JSON Schema na rota: `question` de 1 a 2000 caracteres e com algum caractere
   visível; `k` inteiro de 1 a 20 (padrão `ANSWER_TOP_K`, 5).
3. **Recuperação** (`createPgVectorRetriever`): a pergunta vira um vetor com
   `provider.embed([pergunta], 'query')` e `DocumentStore.search` busca os k chunks mais parecidos
   (distância de cosseno, `<=>`), só entre os vetores do mesmo modelo.
   Com `RERANKER=lexical`, `createRerankingRetriever` busca primeiro `RERANK_CANDIDATES` (20) chunks,
   o `LexicalReranker` reordena e ficam os k primeiros.
4. **Sem chunk nenhum**: recusa com `reason: "no_passages"`, sem chamar o modelo.
5. **Montagem do prompt** (`buildAnswerPrompt`, `src/answer/prompt.ts`): os chunks viram passagens
   `S1..Sk` dentro de tags `<passage>`. O prompt de sistema diz que as passagens são dados, não
   instruções. `neutralizeTags` impede que um documento feche a própria tag e finja outra.
6. **Rascunho**: `provider.draftAnswer()` devolve `{ status, answer, citations }`. O Gemini usa
   temperatura 0 e um schema de resposta JSON; a resposta é conferida com Zod.
7. **Verificação** (`answerQuestion`, `src/answer/answer.ts`), o passo que sustenta a promessa da API:
   - se o modelo recusou: `reason: "not_in_documents"`;
   - citações que não são de uma passagem enviada (`S9` quando só houve `S1..S5`) são descartadas;
   - se não sobrou nenhuma citação válida: recusa com `reason: "ungrounded"`.
8. **Resposta**: `status: "answered"`, o texto e, para cada citação, documento, localização, posição
   do chunk e um trecho de até 300 caracteres. A recusa tem sempre o mesmo texto fixo
   (`NOT_FOUND_MESSAGE`). O log guarda o resultado e o número de citações, **não** o texto da pergunta.

## 5. Modelo de dados

Migração única em [`src/db/migrations.ts`](../src/db/migrations.ts):

| Tabela | Colunas e restrições | Por quê |
| --- | --- | --- |
| `documents` | `id uuid` (PK, `gen_random_uuid()`), `filename`, `format` (`CHECK` em pdf/docx/xlsx), `sha256` (`CHECK` de 64 hex), `size_bytes`, `embedding_model`, `chunk_count`, `created_at` | `UNIQUE (sha256, embedding_model)` torna o upload idempotente e resolve a corrida de dois uploads iguais. Índice em `created_at DESC` para a listagem. |
| `chunks` | PK `(document_id, chunk_index)`, `text`, `token_count`, `location jsonb`, `embedding_model`, `embedding vector` | `REFERENCES documents ON DELETE CASCADE`: apagar o documento apaga os chunks. `location` é `jsonb` porque tem três formas (página, aba, corpo). |
| `schema_migrations` | `version` (PK), `name`, `applied_at` | Guarda quais migrações já rodaram. |

A coluna `embedding` é `vector` **sem tamanho fixo**, para que vetores de modelos diferentes (256
dimensões no falso, 768 no Gemini) convivam. Um índice HNSW exige tamanho fixo, então
`ensureVectorIndex()` cria, na partida, um **índice parcial de expressão** por modelo:

```sql
CREATE INDEX IF NOT EXISTS chunks_embedding_<modelo>_hnsw ON chunks
USING hnsw ((embedding::vector(N)) vector_cosine_ops)
WHERE embedding_model = '<modelo>'
```

`vectorSearchSql()` usa o mesmo cast e o mesmo filtro, e por isso o PostgreSQL escolhe esse índice.
Trocar `AI_PROVIDER` exige reenviar os documentos, porque a busca nunca mistura modelos.

## 6. Tecnologias

| Tecnologia | Uso aqui | Por que esta |
| --- | --- | --- |
| Node.js 22 + TypeScript | Linguagem e runtime | Tipos checados no CI (`tsc --noEmit`). O Node 22 roda `.ts` direto (`npm run dev`, scripts e eval); a imagem Docker roda o JavaScript compilado. |
| Fastify 5 | Servidor HTTP | Validação por JSON Schema na rota, hooks (`onRequest`, `onResponse`), logger pino embutido e `inject()` para testar sem porta. |
| PostgreSQL 17 + pgvector | Documentos, chunks e busca vetorial | Um banco só para dados e vetores, com transação e restrição de unicidade. |
| `pg` (node-postgres) | Pool de conexões | SQL escrito à mão, sem ORM: o projeto tem duas tabelas e a consulta vetorial precisa de um formato exato. |
| PGlite | PostgreSQL em WebAssembly, com pgvector, nos testes | `npm test` roda o mesmo SQL sem banco instalado. |
| Zod | Configuração, respostas do Gemini e perguntas do eval | Valida dados de fora do processo antes de usar. |
| unpdf, mammoth, read-excel-file | Leitura de PDF, DOCX e XLSX | Bibliotecas JavaScript puras, sem binário nativo na imagem. |
| `@fastify/multipart`, `@fastify/rate-limit` | Upload com limite de tamanho; limite de requisições | Plugins oficiais do Fastify. |
| prom-client | Métricas Prometheus | Registro próprio por instância do app, o que isola os testes. |
| Vitest | Testes | Roda TypeScript direto; repórter de annotations no GitHub Actions. |
| Docker + Compose | Imagem e ambiente de 1 comando | Build em dois estágios, usuário sem privilégio. |
| GitHub Actions | CI | Três jobs: `build`, `bench` e `docker-smoke` (seção 10). |

## 7. Decisões e alternativas descartadas

**PostgreSQL + pgvector em vez de um banco vetorial dedicado (Pinecone, Qdrant).** Um serviço a menos
para subir e pagar, e documento e chunks ficam na mesma transação. Custo: a busca vetorial divide o
banco com o resto. Um banco dedicado ganharia com dezenas de milhões de vetores ou filtros pesados.

**Índice HNSW em vez de busca exata ou IVFFlat.** Decidido pela medição da seção 11: a busca exata
cresce com a tabela, o HNSW não. IVFFlat precisa de dados já carregados para treinar as listas; o
HNSW pode ser criado com a tabela vazia, que é o caso na partida.

**`hnsw.ef_search` = 100, e não o padrão 40.** Com 50 000 linhas, 40 perdeu 2,3% do top 20 exato e
100 perdeu 0,1%, com 0,18 ms a mais na mediana. O valor é aplicado com `set_config(..., true)` dentro
da transação da busca, para não vazar para outras consultas da mesma conexão do pool, e sobe até k
quando k é maior (seção 8).

**SQL direto em vez de ORM (Prisma, TypeORM).** A consulta vetorial depende de cast, filtro e
`ORDER BY` exatos para usar o índice; um ORM esconderia isso. O custo é mapear linhas à mão
(`toSummary`).

**Provedor falso determinístico em vez de mocks por teste.** O `FakeAiProvider` faz embeddings por
hashing e responde com a frase que mais cobre os termos da pergunta. O pipeline inteiro roda offline,
de graça e sempre igual. Ele prova que o encanamento funciona; não diz nada sobre a qualidade de um
modelo real.

**`fetch` direto em vez do SDK do Gemini.** Cada requisição, timeout e nova tentativa está visível em
`src/ai/gemini.ts`, e os testes injetam um `fetch` falso. Custo: acompanhar mudanças da API à mão.

**Verificar citações depois do modelo, em vez de confiar no prompt.** O prompt pede citações, mas
quem garante é o código: citação inventada é descartada e resposta sem citação válida vira recusa.

**Reranker léxico desligado por padrão.** No eval, ele melhora o recall@3 com chunks de 300 tokens,
mas em 600 e 1000 tokens o ganho é de uma pergunta só e o MRR cai um pouco. Fica disponível com
`RERANKER=lexical`.

**Chave de API em vez de usuários e senhas (JWT/OAuth).** A API é chamada por sistemas, não por
pessoas num navegador. Várias chaves aceitas ao mesmo tempo permitem trocar uma chave sem parar o
serviço. O que falta está na seção 12.

**Sem fila de processamento.** O upload é processado dentro da requisição. Para os tamanhos do limite
(`MAX_UPLOAD_MB`, padrão 20) isso é simples e dá erro imediato ao cliente. Uma fila valeria a pena com
arquivos grandes ou muitos uploads simultâneos.

**Sem tracing OpenTelemetry.** É um processo só; o correlation id nos logs e o histograma de latência
da IA mostram onde a requisição gastou tempo.

## 8. Falhas e concorrência

| Situação | Comportamento | Onde |
| --- | --- | --- |
| Falha no meio do upload (banco cai, IA falha) | A transação faz `ROLLBACK`; nenhum documento fica sem chunks. | `DocumentStore.insert`, `createPgClient().transaction` |
| Mesmo arquivo enviado duas vezes | O segundo encontra o hash e devolve o existente, sem chamar a IA. | `addDocument` |
| Dois uploads iguais ao mesmo tempo | Os dois passam pela checagem do hash; o `UNIQUE` barra o segundo, que recebe o documento do primeiro. Resultado: uma linha. | `isUniqueViolation`, `DocumentStore.insert` |
| Duas instâncias sobem juntas | Migrações e criação de índice rodam numa transação com `pg_advisory_xact_lock`; uma espera a outra. | `migrate`, `ensureVectorIndex` |
| Gemini lento, 408, 429 ou 5xx, erro de rede | Até 3 novas tentativas com backoff exponencial e full jitter (teto de 30 s), respeitando `Retry-After`. Esgotadas: `503 ai_provider_unavailable`. | `GeminiAiProvider.post`, `backoffMs` |
| Gemini devolve outro 4xx ou JSON fora do formato | Falha na hora: `502 ai_provider_error`. | `GeminiAiProvider`, `routes.ts` |
| Banco fora do ar | `/health/ready` responde `503`; `/health/live` continua `200`, então o Docker não reinicia o processo. Uma conexão ociosa que cai não derruba o processo (`pool.on('error')`). | `app.ts`, `db/client.ts` |
| Arquivo renomeado, corrompido ou PDF escaneado sem texto | `415`/`422` com mensagem clara, antes de chamar a IA. | `detectFormat`, `parseDocument` |
| k maior que `ef_search` | `ef_search` sobe até k; sem isso, pedir 100 candidatos devolveria uns 40 sem erro. | `searchBreadth` |
| Desligamento | `SIGINT`/`SIGTERM` fecham o Fastify e o pool antes de sair. | `server.ts` |

## 9. Segurança

- **Autenticação**: toda rota exceto `/health*` e `/metrics` exige chave em `Authorization: Bearer` ou
  `X-API-Key`. O servidor não sobe sem `API_KEYS`, e cada chave precisa de pelo menos 24 caracteres.
- **Comparação em tempo constante**: as chaves são comparadas pelo SHA-256 com `timingSafeEqual`,
  contra todas as chaves, mesmo depois de achar uma (`findKey`).
- **Chave nunca no log**: o log mostra só um id de 12 caracteres derivado do hash (`apiKeyId`).
- **Limite de taxa** por chave (`RATE_LIMIT_PER_MINUTE`, padrão 60); requisições recusadas na
  autenticação não gastam a cota de ninguém.
- **Limites de tamanho**: upload (`MAX_UPLOAD_MB`), corpo JSON de 1 MiB, pergunta de até 2000
  caracteres, nome de arquivo de até 255.
- **Prompt injection**: passagens marcadas como dados no prompt, tags neutralizadas, e citações
  verificadas no código.
- **Injeção em log**: o `X-Request-Id` do cliente só é reaproveitado se for curto e só tiver
  `[A-Za-z0-9._:-]`; senão, gera um UUID novo.
- **Segredos só por ambiente**: `.env` está no `.gitignore`; a chave do Gemini vai em header, nunca na
  URL.
- **Métricas**: `/metrics` pode exigir um token próprio (`METRICS_TOKEN`), que não dá acesso a mais nada.
- **Contêiner**: roda como o usuário `node`; o Compose publica a API só em `127.0.0.1` e não publica o
  banco.

## 10. Observabilidade, testes e CI

**Logs** em JSON (pino), com `reqId` em toda linha da requisição e `apiKeyId` depois da autenticação.
**Métricas**: latência HTTP por rota, latência da IA por operação e resultado (medida por um decorator,
`instrumentProvider`, sem o provedor saber de métricas), respostas por motivo de recusa e uploads por
formato. **Health**: `live` e `ready` separados.

**Testes**: 17 arquivos, 152 testes (`npm test`, rodado em 24/12/2026). Cobrem parsers com arquivos
gerados no teste, chunker, tokenizer, BM25, reranker, provedor falso, provedor Gemini com `fetch`
falso (novas tentativas, `Retry-After`, timeout, respostas inválidas), verificação de citações,
configuração, autenticação e limite (incluindo acesso negado), observabilidade, API completa e o
`DocumentStore`.
Os testes de banco rodam no PGlite e, no CI, também num PostgreSQL real.

**CI** ([`.github/workflows/ci.yml`](../.github/workflows/ci.yml)), em todo push:

1. `build`: `npm ci`, lint, typecheck (erros viram annotations), testes com o serviço
   `pgvector/pgvector:pg17`, conferência de que `eval/resultados.md` bate com uma execução nova do eval,
   e build.
2. `bench`: o benchmark de busca vetorial contra PostgreSQL real, com a tabela no resumo do job.
3. `docker-smoke`: sobe o ambiente com o mesmo `scripts/quickstart.sh` do usuário e roda
   `scripts/smoke.ts` contra o contêiner (health, `401` sem chave, upload, resposta com citação,
   recusa e `/metrics`), e confere que o contêiner não roda como root.

**Avaliação de recuperação** (`npm run eval`): 40 perguntas sobre o corpus fictício (26 respondíveis,
6 armadilhas com premissa falsa, 8 sem resposta). Com BM25 e chunks de 600 tokens: recall@5 de 96,9% e
MRR@10 de 0,795 (de `eval/resultados.md`). Cada pergunta vale 3,1 pontos de recall, então os números
comparam configurações neste corpus, não preveem o comportamento em escala.

**Avaliação com LLM** (`npm run eval:llm`): mede acerto, recusas corretas e alucinações com o Gemini e
um juiz LLM. **Pendente**: ainda não rodou, porque nenhuma chave foi configurada; nenhum número desse
eval foi publicado.

## 11. Desempenho

`scripts/bench-vector-search.ts` mede a busca pelo mesmo caminho da API (`DocumentStore.search`), com
vetores sintéticos de 768 dimensões. Resultado do job `bench` no commit `54e177a` (PostgreSQL 17.12,
pgvector 1.0.0, runner do GitHub com 4 vCPU; 200 consultas, k = 20):

| Linhas | Modo | p50 (ms) | Recall@20 |
| --- | --- | --- | --- |
| 10 000 | exato, sem índice | 44,40 | — |
| 10 000 | HNSW, ef_search = 100 | 1,69 | 100,0% |
| 50 000 | exato, sem índice | 260,29 | — |
| 50 000 | HNSW, ef_search = 40 | 1,74 | 97,7% |
| 50 000 | HNSW, ef_search = 100 | 1,92 | 99,9% |

Decisões tiradas daí: manter o índice HNSW e usar `ef_search` = 100. A tabela completa e os limites da
medição (vetores sintéticos, runner compartilhado) estão no [README](../README.md#vector-search-benchmark).

## 12. Limites conhecidos

- **O provedor falso não mede qualidade.** A qualidade real depende do eval com LLM, ainda pendente.
- **O limite de taxa vive na memória de um processo.** Com N réplicas, cada chave ganha até N vezes o
  limite. Um armazenamento compartilhado (Redis) resolveria.
- **Chaves sem escopo.** Toda chave pode ler, enviar e apagar; não existe chave só de leitura.
- **Sem limite por IP para chaves erradas.** Depende de as chaves serem longas e aleatórias.
- **Tokenizer aproximado.** Conta tokens de forma própria; o tokenizer de um modelo real costuma contar
  mais para o mesmo texto.
- **DOCX sem página.** A citação de DOCX aponta o corpo do documento e a posição do chunk, não a página.
- **PDF escaneado é recusado.** Não há OCR.
- **Upload síncrono.** O arquivo é processado dentro da requisição.
- **Trocar de modelo exige reenviar os documentos.**
- **Corpus pequeno.** Os números do eval comparam configurações; não são uma promessa de precisão.

## 13. Glossário

- **RAG (retrieval-augmented generation)**: buscar trechos relevantes primeiro e só então pedir ao
  modelo uma resposta baseada neles.
- **Chunk**: pedaço de um documento, a unidade que é buscada e citada.
- **Token**: unidade de texto usada para medir tamanho; aqui, uma sequência de letras ou dígitos, ou um
  sinal de pontuação.
- **Embedding**: lista de números (vetor) que representa um texto; textos parecidos têm vetores próximos.
- **Distância de cosseno**: medida de quão diferentes são as direções de dois vetores; `<=>` no pgvector.
- **pgvector**: extensão do PostgreSQL que guarda vetores e faz busca por similaridade.
- **HNSW**: índice em grafo para busca aproximada de vizinhos mais próximos; troca um pouco de precisão
  por muita velocidade. `ef_search` controla quantos candidatos ele examina.
- **Recall@k**: fração das perguntas em que o trecho certo apareceu entre os k primeiros resultados.
- **MRR**: média de 1/posição do primeiro resultado certo; 1,0 quando ele sempre vem em primeiro.
- **BM25**: fórmula clássica de busca por palavras, que pesa termos raros e frequência no trecho.
- **Reranker**: segunda etapa que reordena os candidatos da primeira busca.
- **Idempotente**: repetir a operação não muda o resultado; aqui, reenviar o mesmo arquivo não duplica nada.
- **Advisory lock**: trava do PostgreSQL identificada por um número, usada para coordenar processos.
- **Backoff exponencial com jitter**: esperar cada vez mais entre novas tentativas, com um valor
  aleatório para que vários clientes não tentem todos ao mesmo tempo.
- **Correlation id**: identificador de uma requisição que aparece em todas as linhas de log dela e na
  resposta.
- **Liveness / readiness**: "o processo está vivo" contra "o processo consegue atender agora".
- **Prompt injection**: texto dentro de um documento que tenta dar ordens ao modelo.
- **Decorator**: objeto que envolve outro com a mesma interface para acrescentar um comportamento
  (aqui, medir tempo).
