// Categorias e subcontas contábeis de Saídas (Despesas) baseadas no Plano de Contas oficial do escritório
// Estruturadas nos 9 grupos contábeis com suas respectivas subcontas em ordem alfabética

export interface ExpenseCategoryGroup {
  grupo: string;
  contas: string[];
}

export const EXPENSE_CATEGORIES_DATA: ExpenseCategoryGroup[] = [
  {
    grupo: 'DESPESAS COM PESSOAL',
    contas: [
      'Salários',
      'Vale Refeição',
      'Vale Transporte',
      '13º Salário',
      'Férias',
      'Comissões',
      'Rescisão / Indenização',
      'DARF Previdenciário - INSS',
      'Guia de FGTS',
      'Cursos e Treinamentos',
      'Bônus',
    ],
  },
  {
    grupo: 'DESPESAS ADMINISTRATIVAS',
    contas: [
      'Aluguéis e Condomínios',
      'Água e Esgoto',
      'Energia Elétrica',
      'Telefonia e Internet',
      'Correios e Malotes',
      'Material Auxiliar e de Consumo',
      'Material de Escritório',
      'Serviços de Terceiros',
      'Sistemas',
      'Frete / Motoboy',
      'Lanches e Refeições',
      'Legais e Cartoriais',
      'Manutenção e Conservação',
      'Transporte - Uber / Passagem / Estac.',
      'Associação de Classe',
    ],
  },
  {
    grupo: 'DESPESAS COMERCIAIS',
    contas: [
      'Brindes / Presentes',
      'Marketing',
    ],
  },
  {
    grupo: 'DESPESAS TRIBUTÁRIAS',
    contas: [
      'Guia DAS - Simples Nacional',
      'Guia de ISS',
      'Taxas e Contribuições',
    ],
  },
  {
    grupo: 'DESPESAS FINANCEIRAS',
    contas: [
      'Despesas Bancárias Diversas',
      'Erros e Multas',
      'Juros Passivos',
    ],
  },
  {
    grupo: 'INVESTIMENTOS',
    contas: [
      'CDB DI',
      'Imobilizado - Equipamentos',
      'Imobilizado - Móveis e Utensílios',
    ],
  },
  {
    grupo: 'FINANCIAMENTOS',
    contas: [
      'Empréstimos e Financiamentos',
    ],
  },
  {
    grupo: 'DISTRIBUIÇÃO AOS SÓCIOS',
    contas: [
      'Retirada de Dividendos',
    ],
  },
  {
    grupo: 'MOVIMENTAÇÕES ENTRE CONTAS',
    contas: [
      'Transferências entre Contas',
    ],
  },
].map((g) => ({
  grupo: g.grupo,
  contas: [...g.contas].sort((a, b) => a.localeCompare(b, 'pt-BR')),
}));

// Formas de Pagamento permitidas no controle de saídas
export const EXPENSE_PAYMENT_METHODS = [
  'Itaú (c/c)',
  'Cora (c/c)',
  'Cartão de Crédito',
  'Boleto',
] as const;

export type ExpensePaymentMethod = typeof EXPENSE_PAYMENT_METHODS[number];
