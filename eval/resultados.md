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

## Respostas com LLM

Pendente. Acerto da resposta, recusa correta nas perguntas não respondíveis e taxa de alucinação
dependem do provedor de geração (módulos 4 e 6 do ROADMAP.md) e só serão medidos com `GEMINI_API_KEY`.
Recuperação densa (embeddings) e reranking também entram nesses módulos.
