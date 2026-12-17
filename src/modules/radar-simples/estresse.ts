// TESTE DE ESTRESSE E RITMO HISTÓRICO (17/12/2026), o mesmo método da nota
// técnica do Estado do Pará.
//
// Estresse: o orçamento do precatório, se ainda recebe precatórios (até 1º de
// fevereiro do ano anterior), fecha do tamanho do orçamento anterior; e uma
// parte do que está atrás dele ganha superpreferência e passa à frente. A
// parte é a que as superpreferências têm no orçamento anterior da mesma lista
// (quando a lista diz quais são) ou a informada pela pessoa.
//
// Ritmo histórico: para cada ano do histórico de pagamentos do ente (SICONFI),
// o mês em que o pago no ano alcança o que precisa ser pago até o precatório.

import { preverPrecatorio, simular, type Achado, type Fila, type MesAno, type Premissas } from './calculo'
import { mesAlcancado, type AnoDePagamentos } from './dadosPublicos'
import type { Centavos, ItemFila } from './leitura'

const SUPERPREFERENCIA = /super|idos|doen|defici|pcd|portador|^sim\b/i

/** A parte do orçamento que é de superpreferências, quando a lista diz. */
export function medirSuperpreferencias(fila: Fila, loa: number): { fracao: number; valor: Centavos; total: Centavos } | null {
  const daLoa = fila.itens.filter((i) => i.loa === loa)
  if (!daLoa.length || !daLoa.some((i) => i.preferencia.trim())) return null
  const total = daLoa.reduce((s, i) => s + i.valor, 0)
  const valor = daLoa
    .filter((i) => SUPERPREFERENCIA.test(i.preferencia.trim()) && !/^n[ãa]o\b/i.test(i.preferencia.trim()))
    .reduce((s, i) => s + i.valor, 0)
  return total > 0 ? { fracao: valor / total, valor, total } : null
}

export interface Estresse {
  fracao: number
  origem: string
  loa: number
  aFrente: Centavos
  valor: Centavos
  atras: Centavos
  crescimento: Centavos
  passam: Centavos
  base: MesAno | null
  conservador: MesAno | null
}

const soma = (itens: ItemFila[]) => itens.reduce((s, i) => s + i.valor, 0)

export function montarEstresse(filas: Fila[], partes: Achado[], p: Premissas, fracao: number, origem: string): Estresse | null {
  if (!partes.length) return null
  const { fila, item } = partes[partes.length - 1]
  const loa = item.loa
  if (loa === null) return null
  const ehParte = (i: ItemFila) => partes.some((a) => a.item === i)
  const daLoa = fila.itens.filter((i) => i.loa === loa)
  const posicoes = partes.map((a) => daLoa.indexOf(a.item)).filter((k) => k >= 0)
  if (!posicoes.length) return null
  const primeira = Math.min(...posicoes)
  const ultima = Math.max(...posicoes)
  const aFrente = soma(daLoa.slice(0, primeira).filter((i) => !ehParte(i)))
  const valor = soma(partes.map((a) => a.item))
  const atrasItens = daLoa.slice(ultima + 1).filter((i) => !ehParte(i))
  const atras = soma(atrasItens)
  const anterior = soma(fila.itens.filter((i) => i.loa === loa - 1))
  const aberto = p.dataReferencia < `${loa - 1}-02-02`
  const crescimento = aberto ? Math.max(0, anterior - soma(daLoa)) : 0
  const passam = Math.round(fracao * (atras + crescimento))

  const resta = 1 - fracao
  const bloco = (valorBloco: Centavos, numero: string, preferencia = ''): ItemFila => ({
    ordem: 0, numero, loa, apresentacao: null, valor: valorBloco, natureza: '', preferencia, devedor: '',
  })
  const atrasSet = new Set(atrasItens)
  const novos: ItemFila[] = []
  for (const i of fila.itens) {
    if (i === daLoa[primeira] && passam > 0) novos.push(bloco(passam, 'Estresse: superpreferências que passam à frente', 'Superpreferência'))
    novos.push(atrasSet.has(i) ? { ...i, valor: Math.round(i.valor * resta) } : i)
    if (i === daLoa[daLoa.length - 1] && crescimento > 0) novos.push(bloco(Math.round(crescimento * resta), 'Estresse: precatórios que ainda entram no orçamento'))
  }
  const filasE = filas.map((f) => (f === fila ? { ...f, itens: novos } : f))
  const b = simular(filasE, p, 'base')
  const c = simular(filasE, p, 'conservador')
  const pr = preverPrecatorio(partes, b, c)
  return { fracao, origem, loa, aFrente, valor, atras, crescimento, passam, base: pr.quitacao.base, conservador: pr.quitacao.conservador }
}

/** A parte da lista do precatório no que vence no orçamento dele, somando os tribunais. */
export function parteDaLista(filas: Fila[], fila: Fila, loa: number): number {
  const total = filas.reduce((s, f) => s + soma(f.itens.filter((i) => i.loa === loa)), 0)
  const daFila = soma(fila.itens.filter((i) => i.loa === loa))
  return total > 0 ? daFila / total : 1
}

export interface RitmoHistorico {
  /** O que precisa ser pago no ano, somando os tribunais (já dividido pela parte da lista). */
  necessarioBase: Centavos
  necessarioEstresse: Centavos | null
  parte: number
  linhas: { ano: number; completo: boolean; total: Centavos; base: number | null; estresse: number | null }[]
  /** Necessário ÷ menor ano completo de pagamentos. */
  margemBase: number | null
  margemEstresse: number | null
}

export function ritmoHistorico(
  calendario: AnoDePagamentos[],
  aFrenteMaisValor: Centavos,
  passam: Centavos | null,
  parte: number,
): RitmoHistorico | null {
  const comDados = calendario.filter((a) => a.total > 0)
  if (!comDados.length) return null
  const divisor = parte > 0 ? parte : 1
  const necessarioBase = Math.round(aFrenteMaisValor / divisor)
  const necessarioEstresse = passam !== null ? Math.round((aFrenteMaisValor + passam) / divisor) : null
  const completos = comDados.filter((a) => a.completo)
  const menor = completos.length ? Math.min(...completos.map((a) => a.total)) : null
  return {
    necessarioBase,
    necessarioEstresse,
    parte,
    linhas: comDados.map((a) => ({
      ano: a.ano,
      completo: a.completo,
      total: a.total,
      base: mesAlcancado(a.meses, necessarioBase),
      estresse: necessarioEstresse !== null ? mesAlcancado(a.meses, necessarioEstresse) : null,
    })),
    margemBase: menor ? (necessarioBase / menor) * 100 : null,
    margemEstresse: menor && necessarioEstresse !== null ? (necessarioEstresse / menor) * 100 : null,
  }
}
