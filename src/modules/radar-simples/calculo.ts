// CÁLCULO do Radar de precatórios: o teto da EC 136/2025, de que ano o ente
// está pagando e o mês em que o dinheiro do ente alcança cada precatório.
//
// A simulação anda mês a mês pela fila de cada tribunal. Em cada ano o ente
// paga o que vence naquele ano (os orçamentos atrasados e o do próprio ano),
// limitado ao teto da EC 136, ou o valor anual informado pela pessoa. O
// dinheiro entra em parcelas mensais iguais, do mês de início até dezembro.
// Nenhum precatório é pago antes do ano do seu orçamento.

import type { Centavos, ItemFila } from './leitura'

export interface Fila {
  id: string
  tribunal: string
  arquivo: string
  itens: ItemFila[]
  /** Lista lançada à mão: a posição e a quantidade que a pessoa informou. */
  manual?: { posicao: number | null; quantidade: number | null }
}

export interface Premissas {
  /** Data da posição das listas (aaaa-mm-dd). */
  dataReferencia: string
  /** RCL do ano anterior (RREO do 6º bimestre). */
  rcl: Centavos | null
  /** Mês em que o ente costuma começar a pagar o orçamento do ano (1 a 12). */
  mesInicio: number
  /** Quanto o ente paga de precatórios por ano, quando a pessoa sabe. */
  pagamentoAnual: Centavos | null
}

export type Cenario = 'base' | 'conservador'

/** Faixas do art. 100, § 23 (EC 136/2025): mora/RCL até X% → alíquota Y% da RCL. */
export const FAIXAS: [number, number][] = [
  [15, 1],
  [25, 1.5],
  [35, 2],
  [45, 2.5],
  [55, 3],
  [65, 3.5],
  [75, 4],
  [85, 4.5],
  [Infinity, 5],
]

export interface Enquadramento {
  mora: Centavos
  /** Mora ÷ RCL, em %. */
  razao: number | null
  /** Alíquota do § 23, em %. */
  aliquota: number | null
  teto: Centavos | null
}

export function enquadrar(mora: Centavos, rcl: Centavos | null): Enquadramento {
  if (!rcl || rcl <= 0) return { mora, razao: null, aliquota: null, teto: null }
  const razao = (mora / rcl) * 100
  const aliquota = FAIXAS.find(([limite]) => razao <= limite)?.[1] ?? 5
  return { mora, razao, aliquota, teto: Math.round((rcl * aliquota) / 100) }
}

/* ------------------------------------------------------------------ */
/* Diagnóstico: de que ano o ente está pagando                          */
/* ------------------------------------------------------------------ */

export interface ResumoLoa {
  loa: number
  quantidade: number
  valor: Centavos
}

export interface Diagnostico {
  tribunal: string
  /** O orçamento mais antigo com valor relevante (5% ou mais da fila). */
  loaEmPagamento: number | null
  /** Sobras de orçamentos mais antigos que ele (poucos precatórios, valor pequeno). */
  residual: { quantidade: number; valor: Centavos; loas: number[] }
  loaMaisAntiga: number | null
  anosDeAtraso: number
  emDia: boolean
  total: Centavos
  quantidade: number
  porLoa: ResumoLoa[]
  /** Valor dos orçamentos que já venceram e continuam na lista. */
  emMora: Centavos
}

export function diagnosticar(fila: Fila, anoAtual: number): Diagnostico {
  const mapa = new Map<number, ResumoLoa>()
  for (const i of fila.itens) {
    if (i.loa === null) continue
    const r = mapa.get(i.loa) ?? { loa: i.loa, quantidade: 0, valor: 0 }
    r.quantidade++
    r.valor += i.valor
    mapa.set(i.loa, r)
  }
  const porLoa = [...mapa.values()].sort((a, b) => a.loa - b.loa)
  const total = fila.itens.reduce((s, i) => s + i.valor, 0)
  const loaMaisAntiga = porLoa[0]?.loa ?? null
  const relevante = porLoa.find((r) => r.valor >= 0.05 * total) ?? porLoa[0]
  const loaEmPagamento = relevante?.loa ?? null
  const antigas = porLoa.filter((r) => loaEmPagamento !== null && r.loa < loaEmPagamento)
  const anosDeAtraso = loaEmPagamento === null ? 0 : Math.max(0, anoAtual - loaEmPagamento)
  return {
    tribunal: fila.tribunal,
    loaEmPagamento,
    residual: {
      quantidade: antigas.reduce((s, r) => s + r.quantidade, 0),
      valor: antigas.reduce((s, r) => s + r.valor, 0),
      loas: antigas.map((r) => r.loa),
    },
    loaMaisAntiga,
    anosDeAtraso,
    emDia: anosDeAtraso === 0,
    total,
    quantidade: fila.itens.length,
    porLoa,
    emMora: porLoa.filter((r) => r.loa < anoAtual).reduce((s, r) => s + r.valor, 0),
  }
}

/* ------------------------------------------------------------------ */
/* Simulação mês a mês                                                  */
/* ------------------------------------------------------------------ */

export interface MesAno {
  ano: number
  mes: number
}

export interface AnoSimulado {
  ano: number
  mora: Centavos
  aliquota: number | null
  teto: Centavos | null
  devido: Centavos
  pago: Centavos
  mesInicio: number
}

export interface Simulacao {
  cenario: Cenario
  pagamento: Map<ItemFila, MesAno>
  anos: AnoSimulado[]
}

const HORIZONTE = 30

export function simular(filas: Fila[], p: Premissas, cenario: Cenario): Simulacao {
  const y0 = Number(p.dataReferencia.slice(0, 4))
  const m0 = Number(p.dataReferencia.slice(5, 7))
  const d0 = Number(p.dataReferencia.slice(8, 10))
  const primeiroMes0 = d0 <= 15 ? m0 : m0 + 1
  const fator = cenario === 'conservador' ? 0.75 : 1
  const inicioNormal = cenario === 'conservador' ? Math.min(12, p.mesInicio + 3) : p.mesInicio

  const restante = new Map<ItemFila, number>()
  for (const f of filas) for (const i of f.itens) restante.set(i, i.valor)
  const pagamento = new Map<ItemFila, MesAno>()
  const anos: AnoSimulado[] = []
  const loaDe = (i: ItemFila) => i.loa ?? y0 + 1
  // Ente que JÁ está atrasado paga no ritmo do teto (ou do valor informado);
  // ente em dia paga o que vence em cada ano.
  // Sobras antigas pequenas (precatório suspenso, pendência do credor) não
  // fazem do ente um atrasado: só quando passam de 5% da fila.
  let moraHoje = 0
  let totalHoje = 0
  for (const f of filas)
    for (const i of f.itens) {
      totalHoje += i.valor
      if (i.loa !== null && i.loa < y0) moraHoje += i.valor
    }
  const atrasadoHoje = moraHoje > 0.05 * totalHoje
  // O ritmo médio do ente em dia: a média dos orçamentos da lista, do ano da
  // lista em diante. No cenário conservador, ele paga 75% do que deve, mas não
  // menos que 75% desse ritmo; sem esse piso, as sobras encolheriam 25% ao ano
  // e nunca acabariam de ser pagas.
  const porAno = new Map<number, number>()
  for (const f of filas)
    for (const i of f.itens) if (i.loa !== null && i.loa >= y0) porAno.set(i.loa, (porAno.get(i.loa) ?? 0) + i.valor)
  const ritmoMedio = porAno.size ? [...porAno.values()].reduce((s, v) => s + v, 0) / porAno.size : 0

  for (let ano = y0; ano <= y0 + HORIZONTE; ano++) {
    let mora = 0
    for (const [i, r] of restante) if (r > 0.5 && i.loa !== null && i.loa < ano) mora += r
    const enq = enquadrar(Math.round(mora), p.rcl)
    const devidoPorFila = filas.map((f) => f.itens.reduce((s, i) => s + (loaDe(i) <= ano ? restante.get(i) ?? 0 : 0), 0))
    const devido = devidoPorFila.reduce((s, v) => s + v, 0)
    if ([...restante.values()].every((r) => r <= 0.5)) break

    const inicio = ano === y0 ? Math.max(inicioNormal, primeiroMes0) : inicioNormal
    const meses = 12 - inicio + 1
    if (devido <= 0.5 || meses <= 0) {
      anos.push({ ano, mora, aliquota: enq.aliquota, teto: enq.teto, devido, pago: 0, mesInicio: inicio })
      continue
    }
    // No ano da lista, só a parte do ano que ainda falta.
    const fracao = ano === y0 ? Math.min(1, meses / (12 - inicioNormal + 1)) : 1
    let orcamento: number
    if (p.pagamentoAnual !== null) orcamento = p.pagamentoAnual * fracao * fator
    else if (atrasadoHoje && enq.teto !== null) orcamento = enq.teto * fracao * fator
    // Em dia: paga o que vence (no conservador, com o piso do ritmo médio),
    // espalhado até dezembro.
    else orcamento = Math.min(devido, Math.max(devido, ritmoMedio * fracao) * fator)
    if (enq.teto !== null) orcamento = Math.min(orcamento, enq.teto * fracao)

    let pagoNoAno = 0
    filas.forEach((f, k) => {
      const parte = (orcamento * devidoPorFila[k]) / devido
      const mensal = parte / meses
      let caixa = 0
      for (let mes = inicio; mes <= 12; mes++) {
        caixa += mensal
        for (const i of f.itens) {
          if (caixa <= 0.5) break
          const r = restante.get(i) ?? 0
          if (r <= 0.5 || loaDe(i) > ano) continue
          const usa = Math.min(caixa, r)
          restante.set(i, r - usa)
          caixa -= usa
          pagoNoAno += usa
          if (r - usa <= 0.5) pagamento.set(i, { ano, mes })
        }
      }
    })
    anos.push({ ano, mora, aliquota: enq.aliquota, teto: enq.teto, devido, pago: pagoNoAno, mesInicio: inicio })
  }
  return { cenario, pagamento, anos }
}

/* ------------------------------------------------------------------ */
/* Lista lançada à mão (painéis que não deixam baixar, como o do TJPA)  */
/* ------------------------------------------------------------------ */

export interface LinhaManual {
  loa: number
  /** Valor total do orçamento na lista (com o precatório dentro, se for o caso). */
  valor: Centavos
}

export interface AlvoManual {
  numero: string
  loa: number
  valor: Centavos
  /** Valor dos precatórios do mesmo orçamento que estão à frente, se a pessoa souber. */
  aFrente: Centavos | null
  /** Posição no orçamento e quantos há nele, para estimar o valor à frente. */
  posicao: number | null
  quantidade: number | null
}

/**
 * Monta a fila com blocos: um por orçamento. O orçamento do precatório vira
 * três blocos (à frente, ele, atrás), para a data dele sair certa.
 */
export function filaManual(linhas: LinhaManual[], alvo: AlvoManual | null): { itens: ItemFila[]; avisos: string[] } {
  const avisos: string[] = []
  const bloco = (loa: number, valor: Centavos, numero = ''): ItemFila => ({
    ordem: 0, numero, loa, apresentacao: null, valor, natureza: '', preferencia: '', devedor: '',
  })
  const itens: ItemFila[] = []
  const ordenadas = [...linhas].filter((l) => l.valor > 0).sort((a, b) => a.loa - b.loa)
  if (alvo && !ordenadas.some((l) => l.loa === alvo.loa)) ordenadas.push({ loa: alvo.loa, valor: alvo.valor })
  ordenadas.sort((a, b) => a.loa - b.loa)
  for (const l of ordenadas) {
    if (!alvo || l.loa !== alvo.loa) {
      itens.push(bloco(l.loa, l.valor, `Orçamento ${l.loa}`))
      continue
    }
    const total = Math.max(l.valor, alvo.valor)
    const outros = total - alvo.valor
    let aFrente = alvo.aFrente
    if (aFrente === null && alvo.posicao && alvo.quantidade && alvo.quantidade > 1) {
      aFrente = Math.round((outros * (alvo.posicao - 1)) / (alvo.quantidade - 1))
      avisos.push(
        `O valor à frente do precatório (${reais(aFrente)}) foi estimado pela posição (${alvo.posicao}ª de ${alvo.quantidade}). Com o valor exato, a data fica mais precisa.`,
      )
    }
    if (aFrente === null) {
      aFrente = outros
      avisos.push('Sem a posição do precatório, considerei que todo o orçamento dele está à frente (a data mais tardia).')
    }
    aFrente = Math.min(Math.max(0, aFrente), outros)
    if (aFrente > 0) itens.push(bloco(l.loa, aFrente, `Orçamento ${l.loa} (à frente)`))
    itens.push({ ...bloco(l.loa, alvo.valor, alvo.numero), ordem: alvo.posicao ?? 0 })
    if (outros - aFrente > 0) itens.push(bloco(l.loa, outros - aFrente, `Orçamento ${l.loa} (atrás)`))
  }
  itens.forEach((i, k) => {
    if (!i.ordem) i.ordem = k + 1
  })
  return { itens, avisos }
}

/* ------------------------------------------------------------------ */
/* Consultas                                                            */
/* ------------------------------------------------------------------ */

const soDigitos = (s: string) => s.replace(/\D/g, '')

export interface Achado {
  fila: Fila
  item: ItemFila
  indice: number
}

/** Procura o precatório pelo número (com ou sem pontuação, ou só o começo). */
export function buscarPrecatorio(filas: Fila[], numero: string): Achado[] {
  const busca = soDigitos(numero)
  if (busca.length < 7) return []
  const achados: Achado[] = []
  for (const fila of filas)
    fila.itens.forEach((item, indice) => {
      if (soDigitos(item.numero).includes(busca)) achados.push({ fila, item, indice })
    })
  return achados
}

export interface PrevisaoPrecatorio {
  /** As linhas da lista com este número (a parte superpreferencial e o resto). */
  partes: Achado[]
  fila: Fila
  item: ItemFila
  valorTotal: Centavos
  /** Valor das linhas da mesma lista que vêm antes da última parte. */
  aFrente: Centavos
  aFrenteQuantidade: number
  /** Só as do mesmo orçamento. */
  aFrenteNaLoa: Centavos
  atrasNaLoa: Centavos
  posicaoNaLoa: number
  totalNaLoa: number
  /** Primeiro pagamento (a primeira parte) e quitação (a última). */
  primeiro: { base: MesAno | null; conservador: MesAno | null }
  quitacao: { base: MesAno | null; conservador: MesAno | null }
  loa: number | null
}

const valorDe = (d: MesAno) => d.ano * 12 + d.mes

/** `partes`: as linhas achadas com o MESMO número, na mesma lista. */
export function preverPrecatorio(partes: Achado[], base: Simulacao, conservador: Simulacao): PrevisaoPrecatorio {
  const ultima = partes[partes.length - 1]
  const { fila, item, indice } = ultima
  const antes = fila.itens.slice(0, indice)
  const daLoa = fila.itens.filter((i) => i.loa === item.loa)
  const posicaoNaLoa = daLoa.indexOf(item) + 1
  const datas = (s: Simulacao) => partes.map((a) => s.pagamento.get(a.item) ?? null)
  const cedo = (s: Simulacao) =>
    datas(s).reduce<MesAno | null>((m, d) => (!d ? m : !m || valorDe(d) < valorDe(m) ? d : m), null)
  const tarde = (s: Simulacao) => {
    const ds = datas(s)
    if (ds.some((d) => !d)) return null
    return ds.reduce<MesAno | null>((m, d) => (!m || (d && valorDe(d) > valorDe(m)) ? d : m), null)
  }
  return {
    partes,
    fila,
    item,
    valorTotal: partes.reduce((s, a) => s + a.item.valor, 0),
    aFrente: antes.filter((i) => !partes.some((a) => a.item === i)).reduce((s, i) => s + i.valor, 0),
    aFrenteQuantidade: antes.length,
    aFrenteNaLoa: daLoa.slice(0, posicaoNaLoa - 1).filter((i) => !partes.some((a) => a.item === i)).reduce((s, i) => s + i.valor, 0),
    atrasNaLoa: daLoa.slice(posicaoNaLoa).reduce((s, i) => s + i.valor, 0),
    posicaoNaLoa: fila.manual ? fila.manual.posicao ?? 0 : posicaoNaLoa,
    totalNaLoa: fila.manual ? fila.manual.quantidade ?? 0 : daLoa.length,
    primeiro: { base: cedo(base), conservador: cedo(conservador) },
    quitacao: { base: tarde(base), conservador: tarde(conservador) },
    loa: item.loa,
  }
}

/** Separa os achados por número: um grupo por precatório diferente. */
export function agruparPorNumero(achados: Achado[]): Achado[][] {
  const grupos = new Map<string, Achado[]>()
  for (const a of achados) {
    const k = `${a.fila.id}|${soDigitos(a.item.numero)}`
    grupos.set(k, [...(grupos.get(k) ?? []), a])
  }
  return [...grupos.values()]
}

export interface PrevisaoLoa {
  loa: number
  quantidade: number
  valor: Centavos
  porTribunal: { tribunal: string; quantidade: number; valor: Centavos }[]
  primeiros: { base: MesAno | null; conservador: MesAno | null }
  ultimos: { base: MesAno | null; conservador: MesAno | null }
}

const maisCedo = (a: MesAno | null, b: MesAno | null) =>
  !a ? b : !b ? a : a.ano * 12 + a.mes <= b.ano * 12 + b.mes ? a : b
const maisTarde = (a: MesAno | null, b: MesAno | null, algumSemData: boolean) =>
  algumSemData ? null : !a ? b : !b ? a : a.ano * 12 + a.mes >= b.ano * 12 + b.mes ? a : b

export function preverLoa(filas: Fila[], loa: number, base: Simulacao, conservador: Simulacao): PrevisaoLoa | null {
  const itens = filas.flatMap((f) => f.itens.filter((i) => i.loa === loa))
  if (!itens.length) return null
  const datas = (s: Simulacao) => itens.map((i) => s.pagamento.get(i) ?? null)
  const primeiro = (s: Simulacao) => datas(s).reduce<MesAno | null>((acc, d) => maisCedo(acc, d), null)
  const ultimo = (s: Simulacao) => {
    const ds = datas(s)
    return ds.reduce<MesAno | null>((acc, d) => maisTarde(acc, d, ds.some((x) => x === null)), null)
  }
  return {
    loa,
    quantidade: itens.length,
    valor: itens.reduce((s, i) => s + i.valor, 0),
    porTribunal: filas
      .map((f) => {
        const daLoa = f.itens.filter((i) => i.loa === loa)
        return { tribunal: f.tribunal, quantidade: daLoa.length, valor: daLoa.reduce((s, i) => s + i.valor, 0) }
      })
      .filter((t) => t.quantidade > 0),
    primeiros: { base: primeiro(base), conservador: primeiro(conservador) },
    ultimos: { base: ultimo(base), conservador: ultimo(conservador) },
  }
}

/* ------------------------------------------------------------------ */
/* Formatos                                                             */
/* ------------------------------------------------------------------ */

const MESES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez']

export function mesAno(d: MesAno | null): string {
  return d ? `${MESES[d.mes - 1]}/${d.ano}` : 'depois de 30 anos'
}

export function reais(c: Centavos | null): string {
  if (c === null) return '—'
  return (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
}

/** "R$ 51,7 mi", "R$ 447,1 mi", "R$ 2,3 bi". */
export function reaisCurto(c: Centavos): string {
  const r = c / 100
  if (Math.abs(r) >= 1e9) return `R$ ${(r / 1e9).toLocaleString('pt-BR', { maximumFractionDigits: 2 })} bi`
  if (Math.abs(r) >= 1e6) return `R$ ${(r / 1e6).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} mi`
  if (Math.abs(r) >= 1e3) return `R$ ${(r / 1e3).toLocaleString('pt-BR', { maximumFractionDigits: 0 })} mil`
  return reais(c)
}

export function data(iso: string | null): string {
  if (!iso) return '—'
  return `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`
}

export function porcento(v: number | null, casas = 1): string {
  return v === null ? '—' : `${v.toLocaleString('pt-BR', { maximumFractionDigits: casas, minimumFractionDigits: casas })}%`
}

/** Meses entre o prazo (31/12 do orçamento) e a data; 0 = dentro do prazo. */
export function mesesAposPrazo(d: MesAno | null, loa: number | null): number | null {
  if (!d || loa === null) return null
  return Math.max(0, (d.ano - loa - 1) * 12 + d.mes)
}
