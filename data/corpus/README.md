# Fictitious corpus

**Everything in this folder is fictitious.** The manufacturers, models, part codes, prices and
technical values were invented for this project. Do not use them on real equipment.

| File | Format | Content |
| --- | --- | --- |
| `ventura-vx30-compressor.pdf` | PDF, 5 pages | Rotary screw air compressor: safety, specs, installation, maintenance, troubleshooting, warranty |
| `teracarga-tc25-empilhadeira.pdf` | PDF, 5 pages | Electric forklift: safety rules, specs, battery charging, load handling, fault codes |
| `lumen-gd150-gerador.docx` | DOCX | Diesel generator set: specs, installation, automatic transfer switch, maintenance, protective shutdowns |
| `hidroflux-hb7-bomba.docx` | DOCX | Centrifugal pump: data, suction piping, priming, common problems |
| `polarix-cf400-camara-fria.xlsx` | XLSX, 3 sheets | Cold room: specs, alarm codes, maintenance schedule |
| `pecas-de-reposicao.xlsx` | XLSX, 2 sheets | Spare parts across the equipment above, suppliers and lead times |

The texts are in Brazilian Portuguese, like the eval questions in `eval/perguntas.json`. The source
of every file is `scripts/corpus/content.ts`; regenerate them with `npm run corpus`.
