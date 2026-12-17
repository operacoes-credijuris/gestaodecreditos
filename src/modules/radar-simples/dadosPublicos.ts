// DADOS PÚBLICOS DO ENTE (17/12/2026, pedido da operação: "o máximo de busca
// possível"). Com o nome do ente, o Radar consulta sozinho o SICONFI, do
// Tesouro Nacional, e traz:
//
// - a RCL dos últimos 5 anos e a dos últimos 12 meses (RREO, Anexo 3);
// - a dívida e os precatórios declarados (RGF, Anexo 2), hoje e em 31/12 de
//   cada um dos últimos 5 anos;
// - o serviço da dívida pago no ano anterior (RREO, Anexo 1);
// - os pagamentos de sentenças judiciais mês a mês, dos últimos 3 anos
//   (Matriz de Saldos Contábeis, conta 6.2.2.1.3.04, elemento 91);
// - a dotação inicial das leis orçamentárias para sentenças judiciais (MSC,
//   conta 5.2.2.1.1.01, elemento 91).
//
// O navegador não alcança a API do SICONFI (ela não libera CORS), então as
// consultas passam pela função `radar-siconfi` do Supabase, que só repassa
// consultas a essa API. Toda a leitura dos números fica aqui, para ser testada.

import { supabase } from '@/lib/supabase'
import { normalizar, type Centavos } from './leitura'
import { enquadrar } from './calculo'

export const API_SICONFI = 'https://apidatalake.tesouro.gov.br/ords/siconfi/tt/'

export interface EnteSiconfi {
  cod_ibge: number
  ente: string
  uf: string
  esfera: string
  populacao: number
  cnpj: string
}

export interface Pedido {
  chave: string
  caminho: string
}

/** Linha devolvida pela API (só os campos usados). */
interface Linha {
  conta?: string
  coluna?: string
  valor?: number
  entregavel?: string
  periodo?: number
  periodicidade?: string
  instituicao?: string
  funcao?: string
  subfuncao?: string
  natureza_despesa?: string
  natureza_conta?: string
}

type Resultados = Record<string, { itens?: Linha[]; erro?: string }>

/* ------------------------------------------------------------------ */
/* O ente                                                               */
/* ------------------------------------------------------------------ */

const UF_DO_ESTADO: Record<number, string> = {
  11: 'RO', 12: 'AC', 13: 'AM', 14: 'RR', 15: 'PA', 16: 'AP', 17: 'TO', 21: 'MA', 22: 'PI', 23: 'CE',
  24: 'RN', 25: 'PB', 26: 'PE', 27: 'AL', 28: 'SE', 29: 'BA', 31: 'MG', 32: 'ES', 33: 'RJ', 35: 'SP',
  41: 'PR', 42: 'SC', 43: 'RS', 50: 'MS', 51: 'MT', 52: 'GO', 53: 'DF',
}
const UFS = new Set(Object.values(UF_DO_ESTADO))

export function ufDoEnte(e: EnteSiconfi): string {
  return e.esfera === 'M' ? e.uf : UF_DO_ESTADO[e.cod_ibge] ?? e.uf
}

export function rotuloDoEnte(e: EnteSiconfi): string {
  if (e.esfera === 'E') return `${e.ente} (Estado)`
  if (e.esfera === 'D') return `${e.ente} (Distrito Federal)`
  return `${e.ente} - ${ufDoEnte(e)} (Município)`
}

/**
 * Os entes do SICONFI que batem com o nome digitado. Entende "Estado do Pará",
 * "Município de Forquilha", "Prefeitura de São Mateus", "São Mateus - ES" e
 * "São Mateus/ES". Nome exato vem primeiro; depois, os que contêm o texto.
 */
export function candidatos(entes: EnteSiconfi[], texto: string): EnteSiconfi[] {
  let t = normalizar(texto).replace(/[.,]/g, '')
  let uf: string | null = null
  const fimUf = /(?:\s*[-/(]\s*|\s+)([A-Z]{2})\)?$/.exec(t)
  if (fimUf && UFS.has(fimUf[1])) {
    uf = fimUf[1]
    t = t.slice(0, fimUf.index).trim()
  }
  let esfera: string | null = null
  const estado = /^(GOVERNO D[OAE] )?ESTADO D[OAE]S? /
  const municipio = /^(MUNICIPIO|PREFEITURA( MUNICIPAL)?|CAMARA MUNICIPAL) D[OAE]S? /
  if (estado.test(t)) {
    esfera = 'E'
    t = t.replace(estado, '')
  } else if (municipio.test(t)) {
    esfera = 'M'
    t = t.replace(municipio, '')
  } else if (/^(GOVERNO DO )?DISTRITO FEDERAL$/.test(t)) {
    esfera = 'D'
    t = 'DISTRITO FEDERAL'
  }
  if (!t) return []
  const lista = entes.filter(
    (e) => ['E', 'M', 'D'].includes(e.esfera) && (!esfera || e.esfera === esfera) && (!uf || ufDoEnte(e) === uf),
  )
  const ordem = (a: EnteSiconfi, b: EnteSiconfi) =>
    (a.esfera === 'E' ? 0 : 1) - (b.esfera === 'E' ? 0 : 1) || b.populacao - a.populacao
  const exatos = lista.filter((e) => normalizar(e.ente) === t)
  if (exatos.length) return exatos.sort(ordem)
  return lista
    .filter((e) => normalizar(e.ente).includes(t))
    .sort(ordem)
    .slice(0, 15)
}

/* ------------------------------------------------------------------ */
/* As consultas                                                         */
/* ------------------------------------------------------------------ */

const cod = encodeURIComponent
const filtro = (q: unknown) => `&q=${cod(JSON.stringify(q))}`

export function consultaRreo(ano: number, bimestre: number, anexo: string, e: EnteSiconfi): string {
  return `rreo?an_exercicio=${ano}&nr_periodo=${bimestre}&co_tipo_demonstrativo=RREO&no_anexo=${cod(anexo)}&co_esfera=${e.esfera}&id_ente=${e.cod_ibge}`
}

export function consultaRgf(ano: number, periodicidade: string, periodo: number, e: EnteSiconfi): string {
  return `rgf?an_exercicio=${ano}&in_periodicidade=${periodicidade}&nr_periodo=${periodo}&co_tipo_demonstrativo=RGF&no_anexo=${cod('RGF-Anexo 02')}&co_esfera=${e.esfera}&co_poder=E&id_ente=${e.cod_ibge}`
}

/** Pagamentos (crédito empenhado liquidado pago) em sentenças judiciais no mês. */
export function consultaPagos(ano: number, mes: number, e: EnteSiconfi): string {
  return (
    `msc_orcamentaria?id_ente=${e.cod_ibge}&an_referencia=${ano}&me_referencia=${mes}&co_tipo_matriz=MSCC&classe_conta=6&id_tv=period_change` +
    filtro({ conta_contabil: '622130400', natureza_despesa: { $like: '____91%' } })
  )
}

/** Dotação inicial da lei orçamentária para sentenças judiciais. */
export function consultaDotacao(ano: number, mes: number, e: EnteSiconfi): string {
  return (
    `msc_orcamentaria?id_ente=${e.cod_ibge}&an_referencia=${ano}&me_referencia=${mes}&co_tipo_matriz=MSCC&classe_conta=5&id_tv=ending_balance` +
    filtro({ conta_contabil: '522110100', natureza_despesa: { $like: '____91%' } })
  )
}

async function consultar(pedidos: Pedido[]): Promise<Resultados> {
  const { data, error } = await supabase.functions.invoke('radar-siconfi', { body: { pedidos } })
  if (error) throw new Error('A busca no SICONFI não respondeu. Se continuar, suba o RREO no passo 2.')
  const r = data as { resultados?: Resultados; error?: string } | null
  if (!r?.resultados) throw new Error(r?.error ?? 'A busca no SICONFI não devolveu dados.')
  return r.resultados
}

let entesGuardados: EnteSiconfi[] | null = null

/** A lista de entes do SICONFI (guardada depois da primeira consulta). */
export async function listarEntes(): Promise<EnteSiconfi[]> {
  if (entesGuardados) return entesGuardados
  const r = await consultar([{ chave: 'entes', caminho: 'entes' }])
  const itens = (r.entes?.itens ?? []) as unknown as EnteSiconfi[]
  if (!itens.length) throw new Error(r.entes?.erro ?? 'O SICONFI não devolveu a lista de entes.')
  entesGuardados = itens
  return itens
}

/* ------------------------------------------------------------------ */
/* O que se lê                                                          */
/* ------------------------------------------------------------------ */

export interface Endividamento {
  periodo: string
  dc: Centavos | null
  dcl: Centavos | null
  dclPct: number | null
  limite: Centavos | null
  rcl: Centavos | null
  /** Precatórios vencidos e não pagos (dentro da dívida consolidada). */
  vencidos: Centavos
  /** Precatórios ainda não vencidos (fora da dívida consolidada). */
  aVencer: Centavos
}

export interface GrupoContabil {
  chave: string
  rotulo: string
  total: Centavos
}

export interface AnoDePagamentos {
  ano: number
  /** Centavos por mês; null = mês ainda não publicado. */
  meses: (Centavos | null)[]
  total: Centavos
  completo: boolean
  /** Primeiro mês com pagamento relevante (5% do ano ou mais). */
  inicio: number | null
}

export interface DadosPublicos {
  ente: EnteSiconfi
  anoRef: number
  consultadoEm: string
  rcl: { ano: number; valor: Centavos | null }[]
  rclAnterior: Centavos | null
  rcl12Meses: { valor: Centavos; periodo: string } | null
  endividamento: Endividamento | null
  /** Precatórios declarados no RGF em 31/12 de cada ano (vencidos + a vencer). */
  precatoriosNoAno: { ano: number; valor: Centavos | null }[]
  servicoDivida: { ano: number; juros: Centavos; amortizacao: Centavos } | null
  /** Pagamentos por grupo contábil (função.subfunção) e ano. */
  pagos: Record<string, Record<number, (Centavos | null)[]>>
  grupos: GrupoContabil[]
  dotacao: Record<string, Record<number, Centavos>>
  anosPagos: number[]
  /** Último mês publicado na MSC do ano da consulta. */
  ultimoMes: number
  fontes: { titulo: string; url: string }[]
  avisos: string[]
}

const SUBFUNCOES: Record<string, string> = {
  '846': 'Outros Encargos Especiais',
  '061': 'Ação Judiciária',
  '062': 'Defesa do Interesse Público no Processo Judiciário',
  '092': 'Representação Judicial e Extrajudicial',
  '122': 'Administração Geral',
  '272': 'Previdência do Regime Estatutário',
  '301': 'Atenção Básica',
  '302': 'Assistência Hospitalar e Ambulatorial',
  '303': 'Suporte Profilático e Terapêutico',
  '361': 'Ensino Fundamental',
  '362': 'Ensino Médio',
  '365': 'Educação Infantil',
  '843': 'Serviço da Dívida Interna',
}
const FUNCOES: Record<string, string> = {
  '01': 'Legislativa', '02': 'Judiciária', '03': 'Essencial à Justiça', '04': 'Administração', '06': 'Segurança Pública',
  '08': 'Assistência Social', '09': 'Previdência Social', '10': 'Saúde', '12': 'Educação', '13': 'Cultura',
  '15': 'Urbanismo', '17': 'Saneamento', '18': 'Gestão Ambiental', '20': 'Agricultura', '26': 'Transporte',
  '27': 'Desporto e Lazer', '28': 'Encargos Especiais',
}

export function rotuloDoGrupo(chave: string): string {
  if (chave === 'todas') return 'Todas as sentenças judiciais (elemento 91, inclui RPVs)'
  if (chave === 'sub846') return 'Encargos Especiais (subfunção 846)'
  const [f, s] = chave.split('.')
  return `${FUNCOES[f] ?? `Função ${f}`} / ${SUBFUNCOES[s] ?? `subfunção ${s}`} (${chave})`
}

const reaisParaCentavos = (v: number | undefined | null) => (typeof v === 'number' ? Math.round(v * 100) : null)

function itensDe(r: Resultados, chave: string): Linha[] {
  return r[chave]?.itens ?? []
}

export function rclDoRreo(itens: Linha[]): Centavos | null {
  const linha =
    itens.find((i) => /^RECEITA CORRENTE L[IÍ]QUIDA \(III\)/i.test(i.conta ?? '') && /TOTAL/i.test(i.coluna ?? '')) ??
    itens.find((i) => /^RECEITA CORRENTE L[IÍ]QUIDA\b/i.test(i.conta ?? '') && !/AJUSTADA/i.test(i.conta ?? '') && /TOTAL/i.test(i.coluna ?? ''))
  return reaisParaCentavos(linha?.valor)
}

/** A coluna mais recente do RGF ("Até o 3º Quadrimestre", "Até o 2º Semestre"…). */
function colunaMaisRecente(itens: Linha[]): string | null {
  const colunas = [...new Set(itens.map((i) => i.coluna ?? ''))]
  let melhor: string | null = null
  let n = -1
  for (const c of colunas) {
    const m = /At[ée] o (\d)/i.exec(c)
    if (m && Number(m[1]) > n) {
      n = Number(m[1])
      melhor = c
    }
  }
  return melhor
}

export function endividamentoDoRgf(itens: Linha[], periodo: string): Endividamento | null {
  const coluna = colunaMaisRecente(itens)
  if (!coluna) return null
  const daColuna = itens.filter((i) => i.coluna === coluna)
  const valor = (re: RegExp) => reaisParaCentavos(daColuna.find((i) => re.test(i.conta ?? ''))?.valor)
  const soma = (re: RegExp) => daColuna.filter((i) => re.test(i.conta ?? '')).reduce((s, i) => s + (reaisParaCentavos(i.valor) ?? 0), 0)
  const pct = daColuna.find((i) => /^% da DCL sobre a RCL/i.test(i.conta ?? ''))?.valor
  return {
    periodo,
    dc: valor(/^D[IÍ]VIDA CONSOLIDADA - DC/i),
    dcl: valor(/^D[IÍ]VIDA CONSOLIDADA L[IÍ]QUIDA/i),
    dclPct: typeof pct === 'number' ? pct : null,
    limite: valor(/^LIMITE DEFINIDO POR RESOLU/i),
    rcl: valor(/^RECEITA CORRENTE L[IÍ]QUIDA - RCL/i),
    vencidos: soma(/precat.*vencidos/i),
    aVencer: soma(/precat.*n[ãa]o inclu[ií]dos/i),
  }
}

function servicoDoRreo(itens: Linha[]): { juros: Centavos; amortizacao: Centavos } | null {
  const pago = (re: RegExp) =>
    reaisParaCentavos(itens.find((i) => re.test(i.conta ?? '') && /DESPESAS PAGAS AT[ÉE] O BIMESTRE/i.test(i.coluna ?? ''))?.valor)
  const juros = pago(/^JUROS E ENCARGOS DA D[IÍ]VIDA/i)
  const amortizacao = pago(/^AMORTIZA[ÇC][ÃA]O DA D[IÍ]VIDA/i)
  if (juros === null && amortizacao === null) return null
  return { juros: juros ?? 0, amortizacao: amortizacao ?? 0 }
}

/** Soma por grupo (função.subfunção), em centavos, com o sinal da conta. */
function somaPorGrupo(itens: Linha[], credito: boolean): Record<string, Centavos> {
  const por: Record<string, number> = {}
  for (const i of itens) {
    const k = `${i.funcao ?? '??'}.${i.subfuncao ?? '???'}`
    const v = i.valor ?? 0
    const sinal = credito ? (i.natureza_conta === 'C' ? 1 : -1) : i.natureza_conta === 'D' ? 1 : -1
    por[k] = (por[k] ?? 0) + sinal * v
  }
  return Object.fromEntries(Object.entries(por).map(([k, v]) => [k, Math.round(v * 100)]))
}

/* ------------------------------------------------------------------ */
/* O levantamento                                                       */
/* ------------------------------------------------------------------ */

export interface Entregas {
  rreo: number | null
  rgf: { periodo: number; periodicidade: string } | null
  msc: number | null
}

export function entregas(itens: Linha[]): Entregas {
  const doExecutivo = itens.filter((i) => /governo|prefeitura|poder executivo/i.test(i.instituicao ?? ''))
  const base = doExecutivo.length ? doExecutivo : itens
  const maior = (re: RegExp) => {
    const l = base.filter((i) => re.test(i.entregavel ?? ''))
    return l.length ? l.reduce((a, b) => ((b.periodo ?? 0) > (a.periodo ?? 0) ? b : a)) : null
  }
  const rreo = maior(/Resumido de Execu/i)
  const rgf = maior(/Gest[ãa]o Fiscal/i)
  const msc = maior(/^MSC/i)
  return {
    rreo: rreo?.periodo ?? null,
    rgf: rgf ? { periodo: rgf.periodo ?? 0, periodicidade: rgf.periodicidade ?? 'Q' } : null,
    msc: msc?.periodo ?? null,
  }
}

export function pedidosDoLevantamento(e: EnteSiconfi, anoRef: number, atual: Entregas, anterior: Entregas): Pedido[] {
  const pedidos: Pedido[] = []
  const anos5 = [1, 2, 3, 4, 5].map((k) => anoRef - k)
  const periodicidade = atual.rgf?.periodicidade ?? anterior.rgf?.periodicidade ?? 'Q'
  const fimDoAno = periodicidade === 'S' ? 2 : 3
  for (const ano of anos5) {
    pedidos.push({ chave: `rcl|${ano}`, caminho: consultaRreo(ano, 6, 'RREO-Anexo 03', e) })
    pedidos.push({ chave: `rgf|${ano}`, caminho: consultaRgf(ano, periodicidade, fimDoAno, e) })
  }
  if (atual.rreo) pedidos.push({ chave: 'rcl12', caminho: consultaRreo(anoRef, atual.rreo, 'RREO-Anexo 03', e) })
  if (atual.rgf) pedidos.push({ chave: 'rgfAtual', caminho: consultaRgf(anoRef, atual.rgf.periodicidade, atual.rgf.periodo, e) })
  pedidos.push({ chave: 'servico', caminho: consultaRreo(anoRef - 1, 6, 'RREO-Anexo 01', e) })
  const ultimoMes = atual.msc ?? 0
  for (const ano of [anoRef - 2, anoRef - 1, anoRef]) {
    const meses = ano === anoRef ? ultimoMes : 12
    for (let m = 1; m <= meses; m++) pedidos.push({ chave: `pago|${ano}|${m}`, caminho: consultaPagos(ano, m, e) })
    if (meses) pedidos.push({ chave: `dot|${ano}`, caminho: consultaDotacao(ano, meses, e) })
  }
  return pedidos
}

export function interpretar(e: EnteSiconfi, anoRef: number, atual: Entregas, r: Resultados): DadosPublicos {
  const avisos: string[] = []
  const anos5 = [5, 4, 3, 2, 1].map((k) => anoRef - k)

  const rcl = anos5.map((ano) => ({ ano, valor: rclDoRreo(itensDe(r, `rcl|${ano}`)) }))
  const faltaRcl = rcl.filter((x) => x.valor === null).map((x) => x.ano)
  if (faltaRcl.length) avisos.push(`Não achei a RCL do RREO do 6º bimestre de ${faltaRcl.join(', ')}.`)
  const rcl12 = rclDoRreo(itensDe(r, 'rcl12'))

  let endividamento: Endividamento | null = null
  if (atual.rgf) {
    const rotulo = `RGF ${atual.rgf.periodo}º ${atual.rgf.periodicidade === 'S' ? 'semestre' : 'quadrimestre'} de ${anoRef}`
    endividamento = endividamentoDoRgf(itensDe(r, 'rgfAtual'), rotulo)
  }
  if (!endividamento) {
    const rotulo = `RGF de 31/12/${anoRef - 1}`
    endividamento = endividamentoDoRgf(itensDe(r, `rgf|${anoRef - 1}`), rotulo)
  }
  if (!endividamento) avisos.push('Não achei o Anexo 2 do RGF (dívida e precatórios declarados).')

  const precatoriosNoAno = anos5.map((ano) => {
    const d = endividamentoDoRgf(itensDe(r, `rgf|${ano}`), String(ano))
    return { ano, valor: d ? d.vencidos + d.aVencer : null }
  })

  const s = servicoDoRreo(itensDe(r, 'servico'))
  const servicoDivida = s ? { ano: anoRef - 1, ...s } : null

  const anosPagos = [anoRef - 2, anoRef - 1, anoRef]
  const ultimoMes = atual.msc ?? 0
  // Mês publicado e lido → grupos daquele mês; mês não publicado (ou sem
  // resposta) fica em branco, e não como zero.
  const porMes: Record<string, Record<string, Centavos>> = {}
  for (const ano of anosPagos) {
    const meses = ano === anoRef ? ultimoMes : 12
    for (let m = 1; m <= meses; m++) {
      const chave = `pago|${ano}|${m}`
      if (r[chave] && !r[chave].erro) porMes[`${ano}|${m}`] = somaPorGrupo(itensDe(r, chave), true)
    }
  }
  const pagos: Record<string, Record<number, (Centavos | null)[]>> = {}
  for (const g of new Set(Object.values(porMes).flatMap((o) => Object.keys(o)))) {
    pagos[g] = {}
    for (const ano of anosPagos) {
      pagos[g][ano] = Array.from({ length: 12 }, (_, k) => {
        const doMes = porMes[`${ano}|${k + 1}`]
        return doMes ? doMes[g] ?? 0 : null
      })
    }
  }
  const grupos: GrupoContabil[] = Object.entries(pagos)
    .map(([chave, anos]) => ({
      chave,
      rotulo: rotuloDoGrupo(chave),
      total: Object.values(anos).reduce((s2, ms) => s2 + ms.reduce<number>((t, v) => t + (v ?? 0), 0), 0),
    }))
    .filter((g) => g.total !== 0)
    .sort((a, b) => b.total - a.total)
  if (!grupos.length) avisos.push('Não achei pagamentos de sentenças judiciais (elemento 91) na Matriz de Saldos Contábeis.')
  const errosMsc = Object.keys(r).filter((k) => k.startsWith('pago|') && r[k]?.erro).length
  if (errosMsc) avisos.push(`${errosMsc} mês(es) da Matriz de Saldos Contábeis não responderam; ficaram em branco.`)

  const dotacao: Record<string, Record<number, Centavos>> = {}
  for (const ano of anosPagos) {
    const grupos2 = somaPorGrupo(itensDe(r, `dot|${ano}`), false)
    for (const [g, v] of Object.entries(grupos2)) {
      dotacao[g] ??= {}
      dotacao[g][ano] = v
    }
  }

  const fontes = [
    { titulo: `RREO do 6º bimestre de ${anoRef - 1}, Anexo 3 (RCL)`, url: API_SICONFI + consultaRreo(anoRef - 1, 6, 'RREO-Anexo 03', e) },
    ...(atual.rgf
      ? [{ titulo: `RGF de ${anoRef}, Anexo 2 (dívida e precatórios)`, url: API_SICONFI + consultaRgf(anoRef, atual.rgf.periodicidade, atual.rgf.periodo, e) }]
      : []),
    { titulo: `RREO do 6º bimestre de ${anoRef - 1}, Anexo 1 (serviço da dívida)`, url: API_SICONFI + consultaRreo(anoRef - 1, 6, 'RREO-Anexo 01', e) },
    { titulo: `Matriz de Saldos Contábeis de ${anoRef - 1}, dezembro (sentenças judiciais pagas)`, url: API_SICONFI + consultaPagos(anoRef - 1, 12, e) },
  ]

  return {
    ente: e,
    anoRef,
    consultadoEm: new Date().toISOString().slice(0, 10),
    rcl,
    rclAnterior: rcl.find((x) => x.ano === anoRef - 1)?.valor ?? null,
    rcl12Meses: rcl12 && atual.rreo ? { valor: rcl12, periodo: `12 meses até o ${atual.rreo}º bimestre de ${anoRef}` } : null,
    endividamento,
    precatoriosNoAno,
    servicoDivida,
    pagos,
    grupos,
    dotacao,
    anosPagos,
    ultimoMes,
    fontes,
    avisos,
  }
}

/** Faz o levantamento completo do ente, em duas rodadas de consultas. */
export async function levantarDadosPublicos(e: EnteSiconfi, anoRef: number, aoAvancar?: (texto: string) => void): Promise<DadosPublicos> {
  aoAvancar?.('Vendo quais relatórios o ente já entregou…')
  const r1 = await consultar([
    { chave: 'extrato', caminho: `extrato_entregas?id_ente=${e.cod_ibge}&an_referencia=${anoRef}` },
    { chave: 'extratoAnterior', caminho: `extrato_entregas?id_ente=${e.cod_ibge}&an_referencia=${anoRef - 1}` },
  ])
  const atual = entregas(itensDe(r1, 'extrato'))
  const anterior = entregas(itensDe(r1, 'extratoAnterior'))
  aoAvancar?.('Buscando RREO, RGF e a contabilidade mês a mês (leva até um minuto)…')
  const r2 = await consultar(pedidosDoLevantamento(e, anoRef, atual, anterior))
  return interpretar(e, anoRef, atual, r2)
}

/* ------------------------------------------------------------------ */
/* Contas sobre os dados                                                */
/* ------------------------------------------------------------------ */

/** As linhas contábeis que podem ser escolhidas como "a de precatórios". */
export function opcoesDeLinha(d: DadosPublicos): { chave: string; rotulo: string }[] {
  const tem846 = d.grupos.some((g) => g.chave.endsWith('.846'))
  return [
    ...(tem846 ? [{ chave: 'sub846', rotulo: rotuloDoGrupo('sub846') }] : []),
    ...d.grupos.filter((g) => !(tem846 && g.chave.endsWith('.846'))).slice(0, 8).map((g) => ({ chave: g.chave, rotulo: g.rotulo })),
    { chave: 'todas', rotulo: rotuloDoGrupo('todas') },
  ]
}

/**
 * A linha que o Radar usa sem a pessoa escolher: Encargos Especiais (846),
 * onde os estados lançam os precatórios; senão Judiciária / Ação Judiciária
 * (02.061), comum nos municípios que depositam no tribunal; senão todas.
 */
export function linhaAutomatica(d: DadosPublicos): string {
  if (d.grupos.some((g) => g.chave.endsWith('.846') && g.total > 0)) return 'sub846'
  if (d.grupos.some((g) => g.chave === '02.061' && g.total > 0)) return '02.061'
  return 'todas'
}

const naLinha = (chave: string, linha: string) =>
  linha === 'todas' ? true : linha === 'sub846' ? chave.endsWith('.846') : chave === linha

/** Os pagamentos da linha escolhida, ano a ano, com o mês em que o pagamento começa. */
export function calendarioDaLinha(d: DadosPublicos, linha: string): AnoDePagamentos[] {
  return d.anosPagos.map((ano) => {
    const meses: (Centavos | null)[] = Array(12).fill(null)
    for (const [g, anos] of Object.entries(d.pagos)) {
      if (!naLinha(g, linha)) continue
      const serie = anos[ano]
      if (!serie) continue
      serie.forEach((v, k) => {
        if (v === null) return
        meses[k] = (meses[k] ?? 0) + v
      })
    }
    const total = meses.reduce<number>((s, v) => s + (v ?? 0), 0)
    const completo = meses.every((v) => v !== null)
    const corte = total * 0.05
    const k = total > 0 ? meses.findIndex((v) => (v ?? 0) >= corte && (v ?? 0) > 0) : -1
    return { ano, meses, total, completo, inicio: k >= 0 ? k + 1 : null }
  })
}

/** O mês de início sugerido: o do último ano completo com pagamentos. */
export function mesSugerido(calendario: AnoDePagamentos[]): { mes: number; ano: number } | null {
  const completos = calendario.filter((a) => a.completo && a.total > 0 && a.inicio)
  const ult = completos[completos.length - 1]
  return ult && ult.inicio ? { mes: ult.inicio, ano: ult.ano } : null
}

export function dotacaoDaLinha(d: DadosPublicos, linha: string): { ano: number; valor: Centavos }[] {
  return d.anosPagos
    .map((ano) => ({
      ano,
      valor: Object.entries(d.dotacao)
        .filter(([g]) => naLinha(g, linha))
        .reduce((s, [, anos]) => s + (anos[ano] ?? 0), 0),
    }))
    .filter((x) => x.valor > 0)
}

/** O mês em que o acumulado do ano alcança o valor; null se não alcança. */
export function mesAlcancado(meses: (Centavos | null)[], alvo: Centavos): number | null {
  let soma = 0
  for (let k = 0; k < 12; k++) {
    soma += meses[k] ?? 0
    if (soma >= alvo) return k + 1
  }
  return null
}

export interface FichaEc136 {
  rclAnterior: Centavos | null
  mora: Centavos | null
  razao: number | null
  aliquota: number | null
  repasse: Centavos | null
  mediaRcl: Centavos | null
  anosRcl: number
  mediaPrecatorios: Centavos | null
  anosPrecatorios: number
}

/** A ficha "Se Estado/Município, obedecerá a EC 136/2025" dos fundos. */
export function fichaEc136(d: DadosPublicos): FichaEc136 {
  const rcls = d.rcl.map((x) => x.valor).filter((v): v is number => v !== null)
  const precs = d.precatoriosNoAno.map((x) => x.valor).filter((v): v is number => v !== null)
  const mora = d.endividamento ? d.endividamento.vencidos : null
  const enq = mora !== null && d.rclAnterior ? enquadrar(mora, d.rclAnterior) : null
  return {
    rclAnterior: d.rclAnterior,
    mora,
    razao: enq?.razao ?? null,
    aliquota: enq?.aliquota ?? null,
    repasse: enq?.teto ?? null,
    mediaRcl: rcls.length ? Math.round(rcls.reduce((s, v) => s + v, 0) / rcls.length) : null,
    anosRcl: rcls.length,
    mediaPrecatorios: precs.length ? Math.round(precs.reduce((s, v) => s + v, 0) / precs.length) : null,
    anosPrecatorios: precs.length,
  }
}
