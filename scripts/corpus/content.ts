import { FICTITIOUS_NOTICE, type CorpusDocument } from './types.ts';

/**
 * Fictitious equipment manuals (pt-BR). Every manufacturer, model, part code and number below was
 * invented for this project. Questions in eval/perguntas.json refer to these texts.
 */
export const CORPUS: CorpusDocument[] = [
  {
    format: 'pdf',
    filename: 'ventura-vx30-compressor.pdf',
    title: 'Compressor de Parafuso Ventura VX-30 - Manual de Operação e Manutenção',
    pages: [
      [
        '# Compressor de Parafuso Ventura VX-30',
        'Manual de Operação e Manutenção. Fabricante: Ventura Ar Comprimido Ltda.',
        FICTITIOUS_NOTICE,
        '# 1. Segurança',
        'Nunca abra a carenagem com o compressor energizado. Antes de qualquer intervenção, desligue a chave geral, bloqueie-a com cadeado e etiqueta e aguarde 5 minutos para a despressurização completa do reservatório separador.',
        'O nível de ruído do VX-30 é de 72 dB(A) medido a 1 metro. Mesmo assim, o uso de protetor auricular é obrigatório em operações próximas à máquina por períodos longos.',
        'Não direcione o jato de ar comprimido contra pessoas e não use o ar do compressor para respiração humana sem um sistema de tratamento certificado.',
      ],
      [
        '# 2. Especificações técnicas',
        'Potência do motor principal: 30 cv (22 kW). Alimentação: 380 V trifásico, 60 Hz.',
        'Pressão máxima de trabalho: 10 bar. Vazão efetiva de ar: 3,4 m³/min a 7 bar.',
        'Volume de óleo lubrificante no sistema: 12 litros. Peso da unidade: 520 kg.',
        'Temperatura ambiente de operação permitida: entre 5 °C e 40 °C. Fora dessa faixa, o controlador bloqueia a partida e exibe a mensagem AMBIENTE FORA DA FAIXA.',
        'O controlador eletrônico mantém a pressão entre o ponto de carga (padrão 6,5 bar) e o ponto de alívio (padrão 7,5 bar). Os dois valores podem ser ajustados no menu Parâmetros, respeitando a pressão máxima de trabalho.',
      ],
      [
        '# 3. Instalação',
        'Instale o compressor sobre base plana e nivelada, em local coberto e ventilado. Mantenha distância mínima de 1 metro entre a carenagem e as paredes para garantir a circulação de ar do radiador.',
        'Use um disjuntor dedicado de 63 A e cabos dimensionados por um eletricista habilitado. O aterramento é obrigatório.',
        'Em ambientes com poeira fina, como fábricas de cimento ou serrarias, instale o pré-filtro de admissão opcional; sem ele, o filtro de ar satura rapidamente.',
        'Na primeira partida, verifique o sentido de rotação indicado pela seta na carenagem. Se a rotação estiver invertida, desligue a alimentação e inverta duas fases na entrada do painel. Nunca deixe o compressor girar ao contrário por mais de 3 segundos.',
      ],
      [
        '# 4. Plano de manutenção preventiva',
        'Diariamente: drene o condensado do reservatório de ar e verifique o nível de óleo pelo visor com a máquina parada.',
        'A cada 500 horas: limpe o filtro de ar com ar comprimido de dentro para fora; troque o elemento se estiver danificado.',
        'A cada 2.000 horas: troque o óleo lubrificante e o filtro de óleo. Use somente o lubrificante sintético VentLub S46.',
        'A cada 4.000 horas: troque o elemento separador ar/óleo.',
        'A cada 8.000 horas: faça a revisão dos rolamentos do motor elétrico e a inspeção geral da unidade compressora por um técnico autorizado.',
        'Registre cada manutenção no livro de serviço que acompanha o equipamento.',
      ],
      [
        '# 5. Diagnóstico de falhas',
        'Desarme por alta temperatura: o compressor desliga quando a temperatura de descarga ultrapassa 110 °C. Causas mais comuns: radiador sujo, nível de óleo baixo ou temperatura ambiente acima de 40 °C. Limpe o radiador e confira o nível antes de religar.',
        'Pressão não sobe: verifique se a válvula de admissão está travada e procure vazamentos na rede de ar.',
        'Consumo de óleo alto ou óleo na linha de ar: o elemento separador ar/óleo provavelmente está saturado e deve ser trocado.',
        '# 6. Garantia',
        'A garantia é de 24 meses ou 10.000 horas de operação, o que ocorrer primeiro, e depende das manutenções preventivas registradas no livro de serviço.',
      ],
    ],
  },
  {
    format: 'pdf',
    filename: 'teracarga-tc25-empilhadeira.pdf',
    title: 'Empilhadeira Elétrica Teracarga TC-25 - Manual do Operador',
    pages: [
      [
        '# Empilhadeira Elétrica Teracarga TC-25',
        'Manual do Operador. Fabricante: Teracarga Movimentação S.A.',
        FICTITIOUS_NOTICE,
        '# 1. Regras de segurança',
        'Somente operadores habilitados, com treinamento conforme a NR-11, podem conduzir a TC-25.',
        'Use sempre o cinto de segurança. Nunca transporte pessoas nos garfos ou sobre a carga, em nenhuma velocidade.',
        'Em áreas com circulação de pedestres, a velocidade máxima é de 5 km/h. Buzine ao passar por cruzamentos e portas.',
      ],
      [
        '# 2. Especificações técnicas',
        'Capacidade nominal: 2.500 kg com centro de carga de 500 mm. Altura máxima de elevação: 4,8 m.',
        'Bateria de tração: 48 V, 560 Ah, chumbo-ácido. Autonomia típica: um turno de 8 horas.',
        'Velocidade máxima: 16 km/h sem carga e 14 km/h com carga. Raio de giro: 2,1 m.',
        'Inclinação máxima de rampa: 10% com carga nominal.',
      ],
      [
        '# 3. Bateria e recarga',
        'Coloque a bateria para carregar quando o indicador de carga chegar a 20%. Evite cargas parciais frequentes, que reduzem a vida útil da bateria.',
        'A carga completa leva cerca de 8 horas. A cada 10 cargas, execute o ciclo de equalização no carregador.',
        'Complete o nível com água destilada uma vez por semana, sempre depois da carga completa e nunca antes, porque o eletrólito se expande durante a carga e pode transbordar.',
        'A área de recarga deve ser ventilada: durante a carga a bateria libera hidrogênio, um gás inflamável. Não fume nem produza faíscas no local.',
      ],
      [
        '# 4. Operação segura com carga',
        'Antes de cada turno, faça a inspeção pré-uso: freios, buzina, luzes, vazamentos hidráulicos, correntes do mastro e garfos sem trincas. Se algum item falhar, não opere a empilhadeira e avise a manutenção.',
        'Ao se deslocar, mantenha a carga baixa, entre 15 e 20 cm do piso, com o mastro inclinado para trás.',
        'Em rampas, suba de frente quando estiver com carga e desça de ré quando estiver com carga. Sem carga, faça o contrário. Nunca faça curvas em rampas.',
      ],
      [
        '# 5. Códigos de falha exibidos no painel',
        'F03 - sobretemperatura do controlador: pare a máquina e aguarde o resfriamento por 15 minutos.',
        'F07 - tensão da bateria baixa, abaixo de 42 V: a velocidade é reduzida automaticamente; leve a empilhadeira para recarga.',
        'F12 - falha no sensor do pedal acelerador: a tração é bloqueada; chame a assistência técnica.',
        'F21 - assento sem operador detectado: a tração é bloqueada até o operador sentar.',
        '# 6. Manutenção preventiva',
        'A cada 250 horas: lubrifique as correntes do mastro e verifique o nível do óleo hidráulico (ISO VG 32).',
      ],
    ],
  },
  {
    format: 'docx',
    filename: 'lumen-gd150-gerador.docx',
    title: 'Grupo Gerador a Diesel Lumen GD-150 - Manual de Serviço',
    sections: [
      {
        heading: 'Grupo Gerador a Diesel Lumen GD-150 - Manual de Serviço',
        paragraphs: ['Fabricante: Lumen Energia Ltda.', FICTITIOUS_NOTICE],
      },
      {
        heading: '1. Especificações',
        paragraphs: [
          'Potência: 150 kVA em regime de emergência (standby) e 136 kVA em regime contínuo (prime).',
          'Motor diesel de 6 cilindros, 1.800 rpm. Tanque de combustível incorporado de 300 litros.',
          'Consumo de combustível a 75% da carga: 28 litros por hora, o que dá uma autonomia aproximada de 10 horas com o tanque cheio.',
          'Bateria de partida: 24 V.',
        ],
      },
      {
        heading: '2. Instalação',
        paragraphs: [
          'O escapamento deve sempre descarregar na área externa. Nunca opere o gerador em ambiente fechado: os gases de escape contêm monóxido de carbono, que é inodoro e mortal.',
          'O aterramento do grupo gerador é obrigatório. O tanque externo, quando usado, precisa de bacia de contenção com capacidade de 110% do volume do tanque.',
        ],
      },
      {
        heading: '3. Quadro de transferência automática (QTA)',
        paragraphs: [
          'Quando a rede da concessionária falha, o QTA dá partida no gerador e transfere a carga em até 10 segundos.',
          'Quando a rede volta, o QTA aguarda 2 minutos de rede estável antes de retransferir a carga, para evitar oscilações.',
          'Depois da retransferência, o gerador funciona por 5 minutos sem carga para resfriamento antes de desligar.',
        ],
      },
      {
        heading: '4. Manutenção',
        paragraphs: [
          'Semanalmente: faça o teste de funcionamento em vazio por 15 minutos e drene a água do separador de combustível.',
          'Troque o óleo do motor e o filtro de óleo a cada 250 horas de operação ou a cada 12 meses, o que ocorrer primeiro.',
          'Troque o filtro de combustível a cada 500 horas.',
          'Substitua o líquido de arrefecimento a cada 2 anos.',
        ],
      },
      {
        heading: '5. Alarmes e paradas de proteção',
        paragraphs: [
          'Baixa pressão de óleo: o motor para quando a pressão fica abaixo de 1,0 bar.',
          'Alta temperatura do líquido de arrefecimento: o motor para acima de 105 °C.',
          'Sobrevelocidade: o motor para ao atingir 1.980 rpm.',
          'Depois de qualquer parada de proteção, identifique e corrija a causa antes de dar nova partida.',
        ],
      },
    ],
  },
  {
    format: 'docx',
    filename: 'hidroflux-hb7-bomba.docx',
    title: 'Bomba Centrífuga Hidroflux HB-7 - Guia de Instalação',
    sections: [
      {
        heading: 'Bomba Centrífuga Hidroflux HB-7 - Guia de Instalação',
        paragraphs: ['Fabricante: Hidroflux Bombas Ltda.', FICTITIOUS_NOTICE],
      },
      {
        heading: '1. Dados técnicos',
        paragraphs: [
          'Vazão máxima: 18 m³/h. Altura manométrica máxima: 42 mca (metros de coluna de água).',
          'Motor de 7,5 cv, alimentação 220/380 V trifásica.',
          'Temperatura máxima do líquido bombeado: 80 °C. A bomba é indicada para água limpa, sem sólidos em suspensão.',
          'Os rolamentos são blindados e lubrificados permanentemente; não precisam de relubrificação.',
        ],
      },
      {
        heading: '2. Tubulação de sucção',
        paragraphs: [
          'O diâmetro da tubulação de sucção deve ser igual ou maior que o diâmetro da boca de sucção da bomba.',
          'Instale uma válvula de pé com crivo na extremidade da sucção.',
          'A altura máxima de sucção é de 6 metros. Acima disso, a bomba perde a escorva e pode cavitar.',
        ],
      },
      {
        heading: '3. Escorva e partida',
        paragraphs: [
          'A HB-7 não pode funcionar a seco: sem líquido, o selo mecânico se danifica em poucos segundos.',
          'Antes da primeira partida, escorve a bomba: encha completamente a carcaça e a tubulação de sucção com água pelo bujão de escorva, até o ar sair.',
          'Dê a partida com o registro de recalque parcialmente fechado e abra-o aos poucos.',
        ],
      },
      {
        heading: '4. Problemas comuns',
        paragraphs: [
          'Cavitação: ruído parecido com cascalho dentro da bomba e queda de vazão. Causas mais comuns: tubulação de sucção longa demais, crivo ou filtro entupido, ou altura de sucção acima do limite.',
          'Vazamento pelo selo mecânico: a vida útil típica do selo é de 8.000 horas. Gotejamento visível indica que o selo deve ser trocado.',
        ],
      },
    ],
  },
  {
    format: 'xlsx',
    filename: 'polarix-cf400-camara-fria.xlsx',
    sheets: [
      {
        name: 'Especificações',
        rows: [
          ['Parâmetro', 'Valor'],
          ['Equipamento', 'Câmara frigorífica Polarix CF-400 (documento fictício)'],
          ['Aplicação', 'Armazenamento de produtos congelados'],
          ['Faixa de temperatura interna', '-25 °C a -18 °C'],
          ['Volume interno', '40 m³'],
          ['Gás refrigerante', 'R-448A'],
          ['Carga de gás', '6,5 kg'],
          ['Alimentação', '380 V trifásico, 60 Hz'],
          ['Degelo', 'Por resistência elétrica, a cada 6 horas, duração máxima de 30 minutos'],
        ],
      },
      {
        name: 'Alarmes',
        rows: [
          ['Código', 'Descrição', 'Ação recomendada'],
          ['A1', 'Temperatura interna acima de -15 °C por mais de 30 minutos', 'Verificar porta, degelo e carga de gás; transferir produtos se não normalizar em 1 hora'],
          ['A2', 'Porta aberta por mais de 3 minutos', 'Fechar a porta e verificar o sensor magnético'],
          ['A3', 'Falha no sensor de temperatura ambiente', 'Substituir o sensor; o controlador opera em modo de emergência por tempo'],
          ['A4', 'Alta pressão no condensador', 'Limpar o condensador e verificar o ventilador'],
          ['A5', 'Baixa pressão de sucção', 'Chamar técnico habilitado para verificar vazamento de gás'],
        ],
      },
      {
        name: 'Manutenção',
        rows: [
          ['Tarefa', 'Frequência', 'Responsável'],
          ['Limpeza do condensador', 'Mensal', 'Equipe de manutenção'],
          ['Verificação da vedação da porta', 'Trimestral', 'Equipe de manutenção'],
          ['Verificação da carga de gás e teste de vazamento', 'Semestral', 'Técnico habilitado em refrigeração'],
          ['Calibração do sensor de temperatura', 'Anual', 'Técnico habilitado em refrigeração'],
        ],
      },
    ],
  },
  {
    format: 'xlsx',
    filename: 'pecas-de-reposicao.xlsx',
    sheets: [
      {
        name: 'Peças',
        rows: [
          ['Código', 'Descrição', 'Equipamento', 'Intervalo de troca', 'Preço de referência (R$, fictício)'],
          ['VX-FO-01', 'Filtro de óleo', 'Compressor Ventura VX-30', '2.000 horas', 189],
          ['VX-SEP-04', 'Elemento separador ar/óleo', 'Compressor Ventura VX-30', '4.000 horas', 1240],
          ['VX-FA-02', 'Elemento do filtro de ar', 'Compressor Ventura VX-30', 'Quando danificado (limpeza a cada 500 horas)', 215],
          ['TC-CH-48', 'Carregador de bateria 48 V', 'Empilhadeira Teracarga TC-25', 'Sob demanda', 6800],
          ['GD-FC-02', 'Filtro de combustível', 'Gerador Lumen GD-150', '500 horas', 132],
          ['GD-FO-03', 'Filtro de óleo do motor', 'Gerador Lumen GD-150', '250 horas ou 12 meses', 98],
          ['HB-SM-07', 'Selo mecânico', 'Bomba Hidroflux HB-7', '8.000 horas ou quando houver gotejamento', 450],
        ],
      },
      {
        name: 'Fornecedores',
        rows: [
          ['Equipamento', 'Fornecedor de peças (fictício)', 'Prazo de entrega'],
          ['Compressor Ventura VX-30', 'Distribuidora Pressão Sul', '3 dias úteis'],
          ['Empilhadeira Teracarga TC-25', 'Teracarga Peças Originais', '7 dias úteis'],
          ['Gerador Lumen GD-150', 'Central Diesel Peças', '5 dias úteis'],
          ['Bomba Hidroflux HB-7', 'Hidroflux Bombas Ltda.', '2 dias úteis'],
        ],
      },
    ],
  },
];
