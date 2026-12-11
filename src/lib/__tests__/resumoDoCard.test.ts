// A linha resumida do card na Análise de crédito (refino visual, 30/11/2026):
// só leitura do que o card já traz — o valor e o devedor da triagem, a melhor
// cotação e a situação de cada fundo.
import { describe, it, expect } from 'vitest'
import {
  desagio,
  devedorDaTriagem,
  melhorCotacao,
  ofertaAnterior,
  situacaoDosFundos,
  valorDaTriagem,
} from '@/lib/resumoDoCard'
import type { KommoLead } from '@/lib/types'

type Card = Pick<KommoLead, 'tags' | 'tags_em' | 'raw'>

const card = (campos: { field_name: string; values: { value: unknown }[] }[], tags: string[] = []): Card => ({
  tags,
  tags_em: null,
  raw: { custom_fields_values: campos },
})

describe('valorDaTriagem', () => {
  it('lê o campo numérico do Kommo', () => {
    expect(valorDaTriagem(card([{ field_name: 'Valor negociado (triagem)', values: [{ value: '214223.19' }] }]))).toBe(214223.19)
  })
  it('acha o campo sem ligar para caixa e acento', () => {
    expect(valorDaTriagem(card([{ field_name: 'VALOR NEGOCIADO (TRIAGEM)', values: [{ value: 1000 }] }]))).toBe(1000)
  })
  it('sem campo, vazio, zero ou texto: null', () => {
    expect(valorDaTriagem(card([]))).toBeNull()
    expect(valorDaTriagem({ raw: null })).toBeNull()
    expect(valorDaTriagem(card([{ field_name: 'Valor negociado (triagem)', values: [{ value: '' }] }]))).toBeNull()
    expect(valorDaTriagem(card([{ field_name: 'Valor negociado (triagem)', values: [{ value: '0' }] }]))).toBeNull()
    expect(valorDaTriagem(card([{ field_name: 'Valor negociado (triagem)', values: [{ value: 'a combinar' }] }]))).toBeNull()
  })
})

describe('devedorDaTriagem', () => {
  it('separa o nome da esfera e deixa o nome legível', () => {
    expect(devedorDaTriagem(card([{ field_name: 'Ente devedor (triagem)', values: [{ value: 'ESTADO DE GOIÁS (ESTADUAL/DIRETA)' }] }]))).toEqual({
      nome: 'Estado de Goiás',
      esfera: 'estadual/direta',
    })
  })
  it('mantém sigla em caixa alta', () => {
    expect(
      devedorDaTriagem(card([{ field_name: 'Ente devedor (triagem)', values: [{ value: 'INSTITUTO NACIONAL DO SEGURO SOCIAL - INSS (FEDERAL/INDIRETA)' }] }]))?.nome,
    ).toBe('Instituto Nacional do Seguro Social - INSS')
  })
  it('o que já vem em caixa mista fica como está', () => {
    expect(devedorDaTriagem(card([{ field_name: 'Ente devedor (triagem)', values: [{ value: 'Estado De Goias (ESTADUAL/DIRETA)' }] }]))?.nome).toBe(
      'Estado De Goias',
    )
  })
  it('sem parêntese, sem esfera; sem campo, null', () => {
    expect(devedorDaTriagem(card([{ field_name: 'Ente devedor (triagem)', values: [{ value: 'União' }] }]))).toEqual({ nome: 'União', esfera: null })
    expect(devedorDaTriagem(card([]))).toBeNull()
  })
})

describe('melhorCotacao', () => {
  it('a maior proposta legível, em reais, e de qual fundo', () => {
    const c = card([
      { field_name: 'BTG', values: [{ value: 'R$ 284.542,58 / R$ 10.000,00' }] },
      { field_name: 'Precatur', values: [{ value: 'R$ 296.913,99 / Spread' }] },
    ])
    expect(melhorCotacao(c)).toEqual({ fundo: 'Precatur', reais: 296913.99 })
  })
  it('sem cotação com valor: null', () => {
    expect(melhorCotacao(card([]))).toBeNull()
    expect(melhorCotacao(card([{ field_name: 'BTG', values: [{ value: 'vão responder amanhã' }] }]))).toBeNull()
  })
})

describe('desagio', () => {
  it('é a fração que a proposta deixa de fora do valor', () => {
    expect(desagio(72, 100)).toBeCloseTo(0.28)
  })
  it('sem um dos dois: null', () => {
    expect(desagio(null, 100)).toBeNull()
    expect(desagio(72, null)).toBeNull()
    expect(desagio(72, 0)).toBeNull()
  })
})

describe('situacaoDosFundos', () => {
  it('todos os fundos, na ordem da casa, com a etiqueta de cada um', () => {
    const s = situacaoDosFundos(card([], ['Cotado BTG', 'Reprovado PJus', 'Enviado PrecPago', 'Erro Domus']))
    const porFundo = Object.fromEntries(s.map((x) => [x.fundo, x.situacao]))
    expect(porFundo.BTG).toBe('cotado')
    expect(porFundo.PJus).toBe('reprovado')
    expect(porFundo.PrecPago).toBe('enviado')
    expect(porFundo.Domus).toBe('erro')
    expect(s.every((x) => ['cotado', 'enviado', 'reprovado', 'erro', 'sem'].includes(x.situacao))).toBe(true)
  })
  it('sem etiqueta, "sem"', () => {
    expect(situacaoDosFundos(card([])).every((x) => x.situacao === 'sem')).toBe(true)
  })
})

// AS FONTES DO VALOR E DO DEVEDOR (revisão de 30/11/2026): a nota de oportunidade,
// a anotação da cotação e, por último, a triagem do Kommo.
import { devedorDoCard, valorDoCard } from '@/lib/resumoDoCard'

const nota = (texto: string, criado_em: string | null = '2026-11-20T10:00:00Z') => ({ texto, criado_em })

describe('valorDoCard', () => {
  it('prefere o valor líquido validado da nota de oportunidade', () => {
    const v = valorDoCard({
      raw: { custom_fields_values: [{ field_name: 'Valor negociado (triagem)', values: [{ value: '349262.68' }] }] },
      notas: [nota('Oportunidade Credijuris — Precatório · TRF1/MG\nCedente: Fulano\nValor líquido validado: R$ 149.719,88')],
    })
    expect(v?.reais).toBe(149719.88)
    expect(v?.fonte).toBe('oportunidade')
  })
  it('sem a nota, a base da última cotação com spread', () => {
    const v = valorDoCard({
      raw: null,
      notas: [
        nota('Etiqueta "Cotado Precatur" aplicada por admin. Cotação: R$ 66.028,01 / R$ 14.971,99 (Spread de 10%), sobre o valor líquido validado de R$ 149.719,88.'),
      ],
    })
    expect(v).toMatchObject({ reais: 149719.88, fonte: 'cotacao' })
  })
  it('a cotação antiga que pôs a proposta no campo do líquido não vira o valor do card (07/12/2026)', () => {
    const v = valorDoCard({
      raw: { custom_fields_values: [{ field_name: 'Valor negociado (triagem)', values: [{ value: '1000' }] }] },
      notas: [
        nota('Cotação Domus alterada por admin: R$ 210.022,57 / R$ 37.062,81 (Spread de 15%), sobre o valor líquido validado de R$ 247.085,38.'),
      ],
    })
    expect(v).toMatchObject({ reais: 1000, fonte: 'triagem' })
  })
  it('por último, a triagem do Kommo, dita como triagem', () => {
    const v = valorDoCard({ raw: { custom_fields_values: [{ field_name: 'Valor negociado (triagem)', values: [{ value: '1000' }] }] }, notas: [] })
    expect(v).toMatchObject({ reais: 1000, fonte: 'triagem' })
    expect(v?.origem).toMatch(/triagem/)
  })
  it('sem nada: null', () => {
    expect(valorDoCard({ raw: null, notas: [nota('Ligar amanhã.')] })).toBeNull()
  })
  // 07/12/2026: a maioria das notas escreve o líquido junto da conta, e a linha
  // ficava com "—" mesmo com a nota de oportunidade no card.
  it('a nota com a conta junto do líquido: lê o líquido, e a dica traz a linha', () => {
    const v = valorDoCard({
      raw: null,
      notas: [
        nota(
          'APROVADO\nOportunidade Credijuris — Precatório · TJGO / GO\nEnte devedor: Município de Caldas Novas\nValor líquido validado: R$ 29.505,46. R$ 5.901,09 (20% Honorários) e R$ 23.604,37 crédito principal.',
        ),
      ],
    })
    expect(v).toMatchObject({ reais: 29505.46, fonte: 'oportunidade' })
    expect(v?.origem).toContain('R$ 29.505,46. R$ 5.901,09')
  })
  it('a nota mais nova vale, mesmo quando só a leitura tolerante a lê', () => {
    const v = valorDoCard({
      raw: null,
      notas: [
        nota('Oportunidade Credijuris\nValor líquido validado: R$ 5.901,09', '2026-12-02T22:00:00Z'),
        nota('Oportunidade Credijuris\nValor líquido validado: R$ 29.505,46. R$ 5.901,09 (20%) e R$ 23.604,37.', '2026-12-03T18:00:00Z'),
      ],
    })
    expect(v?.reais).toBe(29505.46)
  })
})

describe('devedorDoCard', () => {
  it('a linha "Ente devedor:" da anotação, na frente da triagem', () => {
    const d = devedorDoCard({
      raw: { custom_fields_values: [{ field_name: 'Ente devedor (triagem)', values: [{ value: 'OUTRO ENTE (MUNICIPAL/DIRETA)' }] }] },
      notas: [nota('Oportunidade Credijuris\nEnte devedor: ESTADO DE GOIÁS (ESTADUAL/DIRETA)\nValor líquido validado: R$ 1,00')],
    })
    expect(d).toEqual({ nome: 'Estado de Goiás', esfera: 'estadual/direta' })
  })
  it('corta no próximo rótulo quando a nota veio numa linha só', () => {
    const d = devedorDoCard({
      raw: null,
      notas: [nota('Precatur: Nome: Sergio Nº Processo: 1008372 Ente Devedor: INSS Valor total atualizado R$ 213.885,54')],
    })
    expect(d?.nome).toBe('INSS')
  })
  it('sem linha na anotação, a triagem; sem nada, null', () => {
    expect(
      devedorDoCard({ raw: { custom_fields_values: [{ field_name: 'Ente devedor (triagem)', values: [{ value: 'União' }] }] }, notas: [] })?.nome,
    ).toBe('União')
    expect(devedorDoCard({ raw: null, notas: [] })).toBeNull()
  })
})

describe('ofertaAnterior', () => {
  const oferta = (value: unknown) => ofertaAnterior(card([{ field_name: 'OFERTA ANTERIOR', values: [{ value }] }]))

  it('lê o campo numérico ou o valor escrito inteiro', () => {
    expect(oferta('150000')).toEqual({ texto: '150000', reais: 150000, detalhe: '' })
    expect(oferta(98765.4)).toEqual({ texto: '98765.4', reais: 98765.4, detalhe: '' })
    expect(oferta('R$ 120.000,00')?.reais).toBe(120000)
    expect(oferta('1,2 mi')?.reais).toBe(1200000)
  })

  it('no texto livre, separa o valor do detalhe', () => {
    expect(oferta('R$ 150.000,00 — PJUS, 20/11/2026')).toEqual({
      texto: 'R$ 150.000,00 — PJUS, 20/11/2026',
      reais: 150000,
      detalhe: 'PJUS, 20/11/2026',
    })
    expect(oferta('Proposta da Precatur de 350 mil em novembro.')).toMatchObject({
      reais: 350000,
      detalhe: 'Proposta da Precatur de em novembro.',
    })
    expect(oferta('Ofereceram R$ 80.000,00.')).toMatchObject({ reais: 80000, detalhe: 'Ofereceram' })
  })

  it('com mais de um valor, fica o maior (a melhor oferta que o credor tem)', () => {
    expect(oferta('PJUS R$ 100.000,00 / BTG R$ 120.000,00')?.reais).toBe(120000)
  })

  it('número solto (data, percentual, processo) não é dinheiro', () => {
    expect(oferta('Recebeu oferta de 70% em 2025')).toEqual({
      texto: 'Recebeu oferta de 70% em 2025',
      reais: null,
      detalhe: 'Recebeu oferta de 70% em 2025',
    })
  })

  it('sem campo, vazio ou só traço: null', () => {
    expect(ofertaAnterior(card([]))).toBeNull()
    // "OFERTA EXTERNA" (11/12/2026): o campo renomeado no Kommo também vale — e
    // o nome novo vem antes do antigo.
    expect(ofertaAnterior(card([{ field_name: 'Oferta externa', values: [{ value: 'R$ 90.000,00' }] }]))?.reais).toBe(90000)
    expect(
      ofertaAnterior(
        card([
          { field_name: 'Oferta anterior', values: [{ value: 'R$ 50.000,00' }] },
          { field_name: 'Oferta externa', values: [{ value: 'R$ 70.000,00' }] },
        ]),
      )?.reais,
    ).toBe(70000)
    expect(ofertaAnterior({ raw: null })).toBeNull()
    expect(oferta('')).toBeNull()
    expect(oferta(' — ')).toBeNull()
  })
})
