// DEFESA TÉCNICA: o texto que sustenta a data de pagamento, montado com os
// números da consulta. Sai na tela, em texto para copiar e em Word.

import {
  data,
  enquadrar,
  mesesAposPrazo,
  porcento,
  reais,
  reaisCurto,
  type Diagnostico,
  type Fila,
  type MesAno,
  type Premissas,
  type PrevisaoLoa,
  type PrevisaoPrecatorio,
  type Simulacao,
} from './calculo'
import { loaPelaApresentacao, type LeituraDoRreo } from './leitura'

export interface TabelaDaDefesa {
  cabecalho: string[]
  linhas: string[][]
}

export interface Secao {
  titulo: string
  paragrafos: string[]
  itens?: string[]
  tabela?: TabelaDaDefesa
}

export interface DadosDaDefesa {
  ente: string
  precatorio: PrevisaoPrecatorio | null
  loa: PrevisaoLoa | null
  filas: Fila[]
  diagnosticos: Diagnostico[]
  premissas: Premissas
  rreo: LeituraDoRreo | null
  base: Simulacao
  conservador: Simulacao
}

const MESES_EXTENSO = [
  'janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho',
  'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro',
]

function extenso(d: MesAno | null): string {
  return d ? `${MESES_EXTENSO[d.mes - 1]} de ${d.ano}` : 'fora do horizonte de 30 anos'
}

function frasePrazo(sujeito: string, b: MesAno | null, c: MesAno | null, loa: number | null): string {
  const sb = situacao(b, loa)
  const sc = situacao(c, loa)
  return sb === sc ? `Nos dois cenários, ${sujeito} fica ${sb}.` : `No cenário-base, ${sujeito} fica ${sb}; no conservador, ${sc}.`
}

/** Percentual pequeno com casas suficientes para não virar "0,00%". */
function pequeno(v: number | null): string {
  if (v === null) return '—'
  return porcento(v, v > 0 && v < 0.01 ? 4 : 2)
}

function situacao(d: MesAno | null, loa: number | null): string {
  const m = mesesAposPrazo(d, loa)
  if (m === null) return loa === null ? '' : 'não alcança no horizonte'
  return m === 0 ? 'dentro do prazo' : `${m} ${m === 1 ? 'mês' : 'meses'} depois do prazo`
}

export function montarDefesa(d: DadosDaDefesa): Secao[] {
  const { premissas: p } = d
  const anoRef = Number(p.dataReferencia.slice(0, 4))
  const enq = enquadrar(d.diagnosticos.reduce((s, x) => s + x.emMora, 0), p.rcl)
  const secoes: Secao[] = []
  const ente = d.ente ? `o devedor (${d.ente})` : 'o devedor'

  /* 1. Conclusão */
  if (d.precatorio) {
    const pr = d.precatorio
    const prazo = pr.loa ? `31/12/${pr.loa}` : 'não informado'
    const varias = pr.partes.length > 1
    const paragrafos = [
      varias
        ? `Pela projeção, ${ente} quita o precatório ${pr.item.numero} em ${extenso(pr.quitacao.base)} no cenário-base, com o primeiro pagamento em ${extenso(pr.primeiro.base)}. No cenário conservador, a quitação sai em ${extenso(pr.quitacao.conservador)}.`
        : `Pela projeção, ${ente} paga o precatório ${pr.item.numero} em ${extenso(pr.quitacao.base)} no cenário-base e em ${extenso(pr.quitacao.conservador)} no cenário conservador.`,
      `O prazo constitucional é ${prazo}. ${frasePrazo('o pagamento', pr.quitacao.base, pr.quitacao.conservador, pr.loa)}`,
      'As datas são do depósito pelo ente. A transferência ao credor depende do tribunal e costuma levar de 1 a 3 meses depois do depósito.',
    ]
    secoes.push({ titulo: 'Conclusão', paragrafos })
  } else if (d.loa) {
    const l = d.loa
    secoes.push({
      titulo: 'Conclusão',
      paragrafos: [
        `Pela projeção, ${ente} começa a pagar os precatórios do orçamento de ${l.loa} em ${extenso(l.primeiros.base)} e termina em ${extenso(l.ultimos.base)} no cenário-base. No cenário conservador, começa em ${extenso(l.primeiros.conservador)} e termina em ${extenso(l.ultimos.conservador)}.`,
        `O prazo constitucional desse orçamento é 31/12/${l.loa}. ${frasePrazo('o último pagamento', l.ultimos.base, l.ultimos.conservador, l.loa)}`,
        'As datas são do depósito pelo ente. A transferência ao credor depende do tribunal e costuma levar de 1 a 3 meses depois do depósito.',
      ],
    })
  }

  /* 2. Identificação */
  if (d.precatorio) {
    const pr = d.precatorio
    const i = pr.item
    const linhas: string[][] = [
      ['Precatório', i.numero],
      ['Tribunal (lista)', pr.fila.tribunal],
      ['Orçamento (LOA)', i.loa ? String(i.loa) : 'não informado'],
      ['Valor na lista', pr.partes.length > 1 ? `${reais(pr.valorTotal)} (${pr.partes.length} partes: ${pr.partes.map((a) => reais(a.item.valor)).join(' + ')})` : reais(pr.valorTotal)],
      ['Apresentação', data(i.apresentacao)],
      ['Natureza', i.natureza || 'não informada'],
      ['Preferência', pr.partes.map((a) => a.item.preferencia).filter(Boolean).join(' / ') || 'não informada'],
      ['Posição', pr.posicaoNaLoa
        ? `${pr.posicaoNaLoa}ª${pr.totalNaLoa ? ` de ${pr.totalNaLoa}` : ''} do orçamento de ${i.loa ?? '—'}${pr.fila.manual ? ' (informada)' : ' nesta lista'}`
        : 'não informada'],
    ]
    secoes.push({ titulo: 'Identificação do crédito', paragrafos: [], tabela: { cabecalho: ['Item', 'Dado'], linhas } })
  }

  /* 3. Prazo */
  const loaAlvo = d.precatorio?.loa ?? d.loa?.loa ?? null
  if (loaAlvo) {
    const paragrafos = [
      `Pelo art. 100, § 5º, da Constituição (redação da EC 136/2025), o precatório apresentado até 1º de fevereiro entra no orçamento do ano seguinte e deve ser pago até 31 de dezembro desse ano. O orçamento de ${loaAlvo} vence em 31/12/${loaAlvo}.`,
    ]
    const ap = d.precatorio?.item.apresentacao
    if (ap) {
      const pela = loaPelaApresentacao(ap)
      paragrafos.push(
        pela === loaAlvo
          ? `A apresentação em ${data(ap)} confirma o orçamento de ${loaAlvo} pela regra de corte vigente nessa data.`
          : `Atenção: pela data de apresentação (${data(ap)}), a regra de corte indicaria o orçamento de ${pela}, e a lista informa ${loaAlvo}. Vale conferir no tribunal.`,
      )
      const ano = Number(ap.slice(0, 4))
      if (ano >= 2026) {
        const antiga = ap <= `${ano}-04-02` ? ano + 1 : ano + 2
        paragrafos.push(
          antiga === pela
            ? 'A ADI 7873 questiona a EC 136, inclusive a data de corte. Se voltar a regra anterior (2 de abril), o orçamento deste precatório não muda.'
            : `A ADI 7873 questiona a EC 136, inclusive a data de corte. Se voltar a regra anterior (2 de abril), este precatório passaria para o orçamento de ${antiga}.`,
        )
      }
    }
    secoes.push({ titulo: `Prazo constitucional: 31/12/${loaAlvo}`, paragrafos })
  }

  /* 4. Situação do devedor */
  const loas = [...new Set(d.filas.flatMap((f) => f.itens.map((i) => i.loa).filter((x): x is number => x !== null)))].sort((a, b) => a - b)
  const situacoes = d.diagnosticos.map((g) => {
    const base = g.loaEmPagamento === null ? `${g.tribunal}: lista sem orçamento informado.` : g.anosDeAtraso === 0
      ? `${g.tribunal}: a fila começa no orçamento de ${g.loaEmPagamento}; o ente está em dia.`
      : `${g.tribunal}: a fila ainda está no orçamento de ${g.loaEmPagamento}, com ${g.anosDeAtraso} ${g.anosDeAtraso === 1 ? 'ano' : 'anos'} de atraso.`
    const sobra = g.residual.quantidade
      ? ` ${g.residual.quantidade === 1 ? 'Resta 1 precatório' : `Restam ${g.residual.quantidade} precatórios`} de orçamentos mais antigos (${g.residual.loas.join(', ')}), somando ${reais(g.residual.valor)}, valor pequeno diante da fila.`
      : ''
    return base + sobra
  })
  secoes.push({
    titulo: 'Situação do devedor',
    paragrafos: [`Posição das listas em ${data(p.dataReferencia)}.`],
    itens: situacoes,
    tabela: {
      cabecalho: ['Orçamento', ...d.filas.map((f) => f.tribunal), 'Total'],
      linhas: loas.map((loa) => {
        const valores = d.filas.map((f) => f.itens.filter((i) => i.loa === loa).reduce((s, i) => s + i.valor, 0))
        return [String(loa), ...valores.map((v) => (v ? reais(v) : '—')), reais(valores.reduce((s, v) => s + v, 0))]
      }),
    },
  })

  /* 5. Capacidade */
  const paragrafosCap: string[] = []
  if (p.rcl) {
    const fonte = d.rreo?.ente ? ` (RREO de ${d.rreo.ente}${d.rreo.exercicio ? `, exercício ${d.rreo.exercicio}` : ''}${d.rreo.periodo ? `, ${d.rreo.periodo}` : ''})` : ''
    paragrafosCap.push(
      `RCL do ano anterior: ${reais(p.rcl)}${fonte}.`,
      `Estoque em mora nas listas (orçamentos vencidos ainda pendentes): ${reais(enq.mora)}, ou ${pequeno(enq.razao)} da RCL. Pelo art. 100, § 23 (EC 136/2025), a faixa é de ${porcento(enq.aliquota)} da RCL, o que dá um teto anual de ${reais(enq.teto)}.`,
    )
    const proximo = anoRef + 1
    const devidoProx = d.filas.reduce((s, f) => s + f.itens.filter((i) => i.loa !== null && i.loa <= proximo).reduce((t, i) => t + i.valor, 0), 0)
    if (enq.teto) {
      const uso = (devidoProx / enq.teto) * 100
      paragrafosCap.push(
        `O que vence até o orçamento de ${proximo}, somando as listas, é ${reais(devidoProx)}: ${porcento(uso)} do teto. ${uso <= 100 ? 'O teto comporta o pagamento integral.' : 'Isso passa do teto: parte fica para os anos seguintes.'}`,
      )
    }
  } else {
    paragrafosCap.push('A RCL não foi informada; sem ela, a projeção considera que o ente paga o que vence em cada ano, sem o limite do teto.')
  }
  secoes.push({ titulo: 'Capacidade de pagamento (EC 136/2025)', paragrafos: paragrafosCap })

  /* 6. Posição */
  if (d.precatorio) {
    const pr = d.precatorio
    secoes.push({
      titulo: 'Posição na fila',
      paragrafos: [
        pr.fila.manual
          ? `Na lista do ${pr.fila.tribunal}, estão à frente deste precatório ${reais(pr.aFrente)}, dos quais ${reais(pr.aFrenteNaLoa)} são do mesmo orçamento de ${pr.loa ?? '—'}. Atrás dele, no mesmo orçamento, há ${reais(pr.atrasNaLoa)}. A lista foi lançada à mão, por orçamento, a partir do painel do tribunal.`
          : `Na lista do ${pr.fila.tribunal}, estão à frente deste precatório ${reais(pr.aFrente)} (${pr.aFrenteQuantidade} linhas), dos quais ${reais(pr.aFrenteNaLoa)} são do mesmo orçamento de ${pr.loa ?? '—'}. Atrás dele, no mesmo orçamento, há ${reais(pr.atrasNaLoa)}.`,
        'A ordem da lista é a do tribunal: dentro de cada orçamento, as superpreferências e os alimentares vêm antes dos comuns.',
      ],
    })
  }

  /* 7. Cálculo */
  let moraHoje = 0
  let totalHoje = 0
  for (const f of d.filas)
    for (const i of f.itens) {
      totalHoje += i.valor
      if (i.loa !== null && i.loa < anoRef) moraHoje += i.valor
    }
  const ritmo = p.pagamentoAnual !== null
    ? `o valor informado de ${reais(p.pagamentoAnual)} por ano`
    : moraHoje > 0.05 * totalHoje
      ? 'o teto da EC 136, porque já está atrasado'
      : 'tudo o que vence naquele ano, porque está em dia'
  const mes = MESES_EXTENSO[p.mesInicio - 1]
  const anos = d.base.anos.filter((a) => a.devido > 0.5 || a.pago > 0.5).slice(0, 6)
  secoes.push({
    titulo: 'Cálculo da data',
    paragrafos: [
      `A projeção anda mês a mês pela fila de cada tribunal. Em cada ano, o ente paga ${ritmo}, limitado ao teto da EC 136, em parcelas mensais iguais de ${mes} a dezembro. Nenhum precatório é pago antes do ano do seu orçamento. Quando há mais de um tribunal, o dinheiro é dividido na proporção do que vence em cada lista.`,
      'O cenário conservador é um teste de estresse: o ente paga 25% a menos e começa três meses mais tarde. O que sobra passa para o ano seguinte.',
    ],
    tabela: {
      cabecalho: ['Ano', 'Vence (listas)', 'Pago no cenário-base', 'Teto EC 136'],
      linhas: anos.map((a) => [String(a.ano), reaisCurto(Math.round(a.devido)), reaisCurto(Math.round(a.pago)), a.teto === null ? '—' : reaisCurto(a.teto)]),
    },
  })

  /* 8. Garantias */
  secoes.push({
    titulo: 'Garantias jurídicas',
    paragrafos: ['Se o ente não pagar no prazo, a Constituição prevê consequências diretas.'],
    itens: [
      'Art. 100, § 5º: a verba do precatório tem inclusão obrigatória no orçamento.',
      'Art. 100, § 6º: a pedido do credor, cabe sequestro se a ordem da fila for desrespeitada ou se a verba não for incluída no orçamento.',
      'Art. 100, § 27 (EC 136/2025): o atraso no repasse afasta os limites do teto e permite sequestro, responsabilização e a proibição de transferências voluntárias ao ente.',
    ],
  })

  /* 9. Riscos */
  secoes.push({
    titulo: 'Riscos e ressalvas',
    paragrafos: [],
    itens: [
      'Superpreferências (idosos, doença grave, deficiência) deferidas depois desta data passam à frente na fila.',
      'A liberação ao credor depende do tribunal: entre o depósito do ente e a transferência costuma haver de 1 a 3 meses.',
      'Os valores das listas não foram corrigidos até a data de pagamento; a correção do período não muda a ordem da fila.',
      'As listas foram lidas dos arquivos enviados ou lançadas à mão; vale conferir o valor e a posição do precatório na lista original.',
      'A EC 136/2025 está sob exame do STF (ADI 7873).',
    ],
  })

  /* 10. Fontes */
  const fontes = [
    ...(d.rreo ? [`RREO do 6º bimestre${d.rreo.exercicio ? ` de ${d.rreo.exercicio}` : ''}${d.rreo.ente ? ` — ${d.rreo.ente}` : ''} (SICONFI)`] : []),
    ...d.filas.map((f) => `Lista de precatórios do ${f.tribunal}${f.arquivo ? ` (${f.arquivo})` : ''}, posição de ${data(p.dataReferencia)}`),
  ]
  secoes.push({ titulo: 'Fontes', paragrafos: [], itens: fontes })
  return secoes
}

/** A defesa em texto corrido, para copiar. */
export function defesaEmTexto(titulo: string, secoes: Secao[]): string {
  const partes = [titulo.toUpperCase(), '']
  for (const s of secoes) {
    partes.push(s.titulo.toUpperCase())
    partes.push(...s.paragrafos)
    if (s.itens) partes.push(...s.itens.map((i) => `- ${i}`))
    if (s.tabela) {
      partes.push(s.tabela.cabecalho.join(' | '))
      partes.push(...s.tabela.linhas.map((l) => l.join(' | ')))
    }
    partes.push('')
  }
  return partes.join('\n')
}

/** A defesa em Word (.docx). */
export async function defesaEmWord(titulo: string, secoes: Secao[]): Promise<Blob> {
  const docx = await import('docx')
  const { Document, Packer, Paragraph, HeadingLevel, Table, TableRow, TableCell, TextRun, WidthType } = docx
  const filhos: (InstanceType<typeof Paragraph> | InstanceType<typeof Table>)[] = [
    new Paragraph({ text: titulo, heading: HeadingLevel.HEADING_1 }),
  ]
  for (const s of secoes) {
    filhos.push(new Paragraph({ text: s.titulo, heading: HeadingLevel.HEADING_2 }))
    for (const p of s.paragrafos) filhos.push(new Paragraph({ children: [new TextRun(p)], spacing: { after: 120 } }))
    for (const i of s.itens ?? []) filhos.push(new Paragraph({ text: i, bullet: { level: 0 } }))
    if (s.tabela) {
      const linha = (celulas: string[], negrito: boolean) =>
        new TableRow({
          children: celulas.map(
            (c) => new TableCell({ children: [new Paragraph({ children: [new TextRun({ text: c, bold: negrito })] })] }),
          ),
        })
      filhos.push(
        new Table({
          width: { size: 100, type: WidthType.PERCENTAGE },
          rows: [linha(s.tabela.cabecalho, true), ...s.tabela.linhas.map((l) => linha(l, false))],
        }),
      )
      filhos.push(new Paragraph({ text: '' }))
    }
  }
  const doc = new Document({ sections: [{ children: filhos }] })
  return Packer.toBlob(doc)
}

