# Resultados do eval

> Arquivo gerado por `npm run eval`. Não edite à mão: o CI roda `npm run eval -- --check` e falha se
> estes números não baterem com o código e o corpus do commit.

## Recuperação (offline, BM25)

Corpus: 6 documentos fictícios em `data/corpus/` (2 PDF, 2 DOCX, 2 XLSX). Perguntas: 40 em `eval/perguntas.json` (26 respondíveis, 6 com armadilha, 8 não respondíveis).

A recuperação é medida nas 32 perguntas que têm fonte (respondíveis e armadilhas). Um trecho conta como relevante quando é do documento esperado e contém o texto de evidência da pergunta.
Sobreposição entre trechos: 10% do tamanho. MRR considera os 10 primeiros resultados.

| Tamanho do trecho (tokens) | Trechos | recall@3 | recall@5 | recall@8 | MRR@10 |
| --- | --- | --- | --- | --- | --- |
| 300 | 20 | 81.3% | 96.9% | 100.0% | 0.782 |
| 600 | 17 | 84.4% | 96.9% | 100.0% | 0.795 |
| 1000 | 17 | 84.4% | 96.9% | 100.0% | 0.795 |

### Com reranking lexical

O BM25 devolve 20 candidatos e o `LexicalReranker` (`src/retrieval/rerank.ts`) os reordena antes do corte em k: metade da nota vem do BM25 e metade de quanto dos termos da pergunta (com um stemming simples por prefixo) aparece numa mesma frase e no trecho inteiro. Os pesos foram fixados antes de rodar o eval, não ajustados nele.

| Tamanho do trecho (tokens) | recall@3 sem → com | recall@5 sem → com | recall@8 sem → com | MRR@10 sem → com |
| --- | --- | --- | --- | --- |
| 300 | 81.3% → 87.5% | 96.9% → 96.9% | 100.0% → 100.0% | 0.782 → 0.802 |
| 600 | 84.4% → 87.5% | 96.9% → 96.9% | 100.0% → 100.0% | 0.795 → 0.789 |
| 1000 | 84.4% → 87.5% | 96.9% → 96.9% | 100.0% → 100.0% | 0.795 → 0.789 |

Perguntas cuja posição mudou com o reranking (trechos de 600 tokens):

| Pergunta | Sem reranking | Com reranking |
| --- | --- | --- |
| q03 | 5 | 4 |
| q06 | 4 | 3 |
| q07 | 3 | 2 |
| q17 | 1 | 2 |

### Perguntas fora do top 3 com trechos de 600 tokens

| Pergunta | Posição do primeiro trecho relevante |
| --- | --- |
| q02: De quanto em quanto tempo devo trocar o óleo do compressor Ventura? | 6 |
| q03: Qual lubrificante devo usar no VX-30? | 5 |
| q06: Quanto tempo dura a garantia do VX-30? | 4 |
| q08: Qual é a capacidade de carga da empilhadeira TC-25? | 4 |
| q27: Por que o óleo do VX-30 precisa ser trocado a cada 500 horas? | 4 |

### Limites desta medição

- O corpus é pequeno. Com trechos de 1000 tokens, um DOCX inteiro cabe em um trecho, o que facilita a
  recuperação; os números servem para comparar configurações neste corpus, não para prever o
  comportamento com milhares de documentos.
- Trechos nunca atravessam páginas de PDF nem abas de XLSX, então o tamanho máximo só muda o resultado
  onde uma página, aba ou documento DOCX passa do limite.
- Sem stemming: "trocar" (na pergunta) e "troque" (no manual) são termos diferentes para o BM25.
  O reranker usa um stemming por prefixo só na segunda etapa.
- Com 32 perguntas, cada pergunta vale 3,1 pontos de recall; diferenças de uma pergunta não provam
  que uma configuração é melhor em geral.

## Respostas com LLM

Pendente: ainda não há `GEMINI_API_KEY` configurada. `npm run eval:llm` mede acerto da resposta,
recusa correta nas perguntas não respondíveis, recusa indevida e alucinação com o Gemini, com e sem
reranking, e grava o resultado em `eval/resultados-llm.md`. Esse arquivo só existe depois de uma
execução real com a chave; ele não é conferido pelo CI, porque depende de um modelo pago e não determinístico.
