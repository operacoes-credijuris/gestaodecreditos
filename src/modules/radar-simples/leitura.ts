// LEITURA DOS DOCUMENTOS do Radar de precatórios: o RREO (de onde sai a RCL) e
// as listas de precatórios dos tribunais (PDF, Excel, página HTML, CSV ou texto
// colado).
//
// Toda lista vira a mesma coisa, uma TABELA (linhas de células), e uma única
// função (`extrairFila`) acha nela a linha de títulos, as colunas e os
// precatórios. Assim o formato do arquivo não importa: o que importa são os
// títulos das colunas ("Valor", "Vencimento", "Precatório"...).

export type Centavos = number

export interface ItemFila {
  /** Posição na ordem de pagamento da lista (ou a ordem em que aparece). */
  ordem: number
  numero: string
  /** Orçamento (LOA) em que o precatório deve ser pago. */
  loa: number | null
  /** Data de apresentação ao tribunal (aaaa-mm-dd). */
  apresentacao: string | null
  valor: Centavos
  natureza: string
  preferencia: string
  devedor: string
}

export interface LeituraDaFila {
  itens: ItemFila[]
  /** Os títulos das colunas que foram usados, para mostrar à pessoa. */
  colunas: string[]
  /** Devedores achados no arquivo (quando ele traz mais de um). */
  devedores: string[]
  avisos: string[]
}

export interface LeituraDoRreo {
  rcl: Centavos | null
  ente: string | null
  exercicio: number | null
  periodo: string | null
}

/* ------------------------------------------------------------------ */
/* Pequenas leituras                                                    */
/* ------------------------------------------------------------------ */

/** Maiúsculas, sem acento e com um espaço só: "Estado do Pará" → "ESTADO DO PARA". */
export function normalizar(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/\s+/g, ' ')
    .trim()
}

const DINHEIRO = /(?:R\$\s*)?-?\d{1,3}(?:\.\d{3})+,\d{2}|(?:R\$\s*)?-?\d+,\d{2}/g
/** O mesmo padrão, para perguntar se há valor (sem o estado do /g). */
const TEM_DINHEIRO = new RegExp(DINHEIRO.source)

/** "R$ 1.307.767,05", "1307767.05" ou "1307767,05" → centavos. */
export function lerValor(s: string): Centavos | null {
  const t = s.replace(/R\$|\s/g, '')
  if (!t || !/\d/.test(t)) return null
  let n: number
  if (t.includes(',')) n = Number(t.replace(/\./g, '').replace(',', '.'))
  else if (/^\d{1,3}(\.\d{3})+$/.test(t)) n = Number(t.replace(/\./g, ''))
  else n = Number(t)
  if (!Number.isFinite(n) || n < 0) return null
  return Math.round(n * 100)
}

/** Soma todos os valores em reais de uma célula (uma linha pode ter partes). */
function somarValores(celula: string): Centavos | null {
  const achados = celula.match(DINHEIRO)
  if (!achados) return lerValor(celula)
  let total = 0
  for (const a of achados) total += lerValor(a) ?? 0
  return total
}

/** "17/09/2026", "17-09-2026 12:52", "17/09/26" ou "2026-09-17" → "2026-09-17". */
export function lerData(s: string): string | null {
  let m = /(\d{1,2})[/-](\d{1,2})[/-](\d{4}|\d{2})(?!\d)/.exec(s)
  if (m) {
    const ano = m[3].length === 2 ? `20${m[3]}` : m[3]
    return `${ano}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`
  }
  m = /(\d{4})-(\d{2})-(\d{2})/.exec(s)
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null
}

function lerAno(s: string): number | null {
  const m = /(?:^|\D)(20\d{2}|19\d{2})(?!\d)/.exec(s)
  return m ? Number(m[1]) : null
}

function lerInteiro(s: string): number | null {
  const m = /^(\d+)(?:[.,]0+)?$/.exec(s.replace(/[\sº°ª]/g, ''))
  return m ? Number(m[1]) : null
}

/**
 * Orçamento (LOA) pela data de apresentação. Corte: 1º/jul até 2021 (redação
 * original do art. 100, § 5º), 2/abr de 2022 a 2025 (EC 114/2021) e 1º/fev a
 * partir de 2026 (EC 136/2025). Apresentado até o corte → orçamento do ano
 * seguinte; depois → dois anos à frente.
 */
export function loaPelaApresentacao(dataISO: string): number {
  const ano = Number(dataISO.slice(0, 4))
  const mes = Number(dataISO.slice(5, 7))
  const dia = Number(dataISO.slice(8, 10))
  const [mc, dc] = ano <= 2021 ? [7, 1] : ano <= 2025 ? [4, 2] : [2, 1]
  const ateOCorte = mes < mc || (mes === mc && dia <= dc)
  return ateOCorte ? ano + 1 : ano + 2
}

const NUMERO_CNJ = /\d{6,7}-\d{2}\.\d{4}\.\d\.\d{2}\.\d{4}/

/* ------------------------------------------------------------------ */
/* Arquivo → tabela                                                     */
/* ------------------------------------------------------------------ */

export type Tabela = string[][]

/** Texto colado (do Excel, de uma página) → tabela. */
export function tabelaDeTexto(texto: string): Tabela {
  const linhas = texto.split(/\r?\n/).filter((l) => l.trim().length > 0)
  const sep = linhas.some((l) => l.includes('\t')) ? /\t/ : linhas.some((l) => l.includes(';')) ? /;/ : /\s{2,}/
  return linhas.map((l) => l.split(sep).map((c) => c.trim()))
}

/** Página HTML (inclusive o ".xls" que é HTML por dentro) → tabela. */
export function tabelaDeHtml(html: string): Tabela {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const tabela: Tabela = []
  doc.querySelectorAll('tr').forEach((tr) => {
    const celulas = Array.from(tr.querySelectorAll('th,td')).map((c) => (c.textContent ?? '').replace(/\s+/g, ' ').trim())
    if (celulas.some((c) => c)) tabela.push(celulas)
  })
  return tabela
}

/** Planilha .xlsx → tabela (todas as abas, uma depois da outra). */
export async function tabelaDeXlsx(bytes: ArrayBuffer): Promise<Tabela> {
  const ExcelJS = await import('exceljs')
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.load(bytes)
  const tabela: Tabela = []
  wb.eachSheet((aba) => {
    aba.eachRow({ includeEmpty: false }, (linha) => {
      const celulas: string[] = []
      linha.eachCell({ includeEmpty: true }, (celula, col) => {
        const v = celula.value as unknown
        let t = ''
        if (v instanceof Date) t = v.toISOString().slice(0, 10)
        else if (v && typeof v === 'object' && 'result' in v) t = String((v as { result?: unknown }).result ?? '')
        else if (v && typeof v === 'object' && 'richText' in v)
          t = (v as { richText: { text: string }[] }).richText.map((r) => r.text).join('')
        else if (v && typeof v === 'object' && 'text' in v) t = String((v as { text?: unknown }).text ?? '')
        else if (v != null) t = String(v)
        celulas[col - 1] = t.trim()
      })
      tabela.push(Array.from(celulas, (c) => c ?? ''))
    })
  })
  return tabela
}

/** Um pedaço de texto de um PDF, já na posição da página (y cresce para baixo). */
export interface TrechoPdf {
  x: number
  y: number
  w: number
  texto: string
}

/** O texto de cada página do PDF, com a posição de cada pedaço. */
export async function trechosDePdf(bytes: ArrayBuffer): Promise<TrechoPdf[][]> {
  const { carregarPdfjs } = await import('@/lib/pdfjs')
  const pdfjs = await carregarPdfjs()
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(bytes) }).promise
  const paginas: TrechoPdf[][] = []
  for (let p = 1; p <= pdf.numPages; p++) {
    const pagina = await pdf.getPage(p)
    const vista = pagina.getViewport({ scale: 1 })
    const conteudo = await pagina.getTextContent()
    const trechos: TrechoPdf[] = []
    for (const item of conteudo.items as Array<{ str?: string; transform?: number[]; width?: number }>) {
      if (!item.str || !item.str.trim() || !item.transform) continue
      const t = pdfjs.Util.transform(vista.transform, item.transform) as number[]
      // Página deitada: a largura do trecho continua no eixo do texto.
      trechos.push({ x: t[4], y: t[5], w: item.width ?? 0, texto: item.str.trim() })
    }
    paginas.push(trechos)
  }
  return paginas
}

interface LinhaPdf {
  y: number
  trechos: TrechoPdf[]
  texto: string
}

function linhasDaPagina(trechos: TrechoPdf[]): LinhaPdf[] {
  const ordenados = [...trechos].sort((a, b) => a.y - b.y || a.x - b.x)
  const linhas: LinhaPdf[] = []
  for (const t of ordenados) {
    const ultima = linhas.at(-1)
    if (ultima && Math.abs(ultima.y - t.y) <= 2.5) ultima.trechos.push(t)
    else linhas.push({ y: t.y, trechos: [t], texto: '' })
  }
  for (const l of linhas) {
    l.trechos.sort((a, b) => a.x - b.x)
    l.texto = l.trechos.map((t) => t.texto).join(' ')
  }
  return linhas
}

const LINHA_DE_TOTAL = /total|ordem cronol|prefer[eê]ncias?\s+\d{4}|subtotal|p[aá]gina\s+\d/i
const TITULO_DE_PAGINA = /lista|poder judici|tribunal|emiss[aã]o|gerado em|relat[oó]rio/i

/**
 * PDF de lista → tabela. Os títulos das colunas (que podem ocupar várias
 * linhas) dão a posição de cada coluna; cada precatório (a linha com o número
 * do processo) junta as linhas de baixo e de cima que só trazem valores — é o
 * caso do precatório com parte superpreferencial, que ocupa duas linhas.
 */
export function tabelaDePdf(paginas: TrechoPdf[][]): Tabela {
  const tabela: Tabela = []
  let colunas: { rotulo: string; centro: number }[] | null = null
  let cabecalhoPosto = false
  for (const trechos of paginas) {
    const linhas = linhasDaPagina(trechos)
    const ancoras = linhas.filter((l) => NUMERO_CNJ.test(l.texto))
    if (!ancoras.length) continue
    const primeira = ancoras[0]

    // Títulos: o bloco de linhas com letras logo acima do primeiro precatório.
    const acima = linhas.filter((l) => l.y < primeira.y - 2).reverse()
    const bloco: LinhaPdf[] = []
    let yAnterior = primeira.y
    for (const l of acima) {
      const ehDado = NUMERO_CNJ.test(l.texto) || TEM_DINHEIRO.test(l.texto) || /\d{1,2}\/\d{1,2}\/\d{2}/.test(l.texto)
      if (ehDado && !bloco.length) {
        yAnterior = l.y
        continue
      }
      if (yAnterior - l.y > 25 || !/[a-zA-ZÀ-ú]{3}/.test(l.texto) || ehDado) break
      bloco.push(l)
      yAnterior = l.y
    }
    if (bloco.some((l) => /valor/i.test(l.texto))) {
      const itens = bloco.flatMap((l) => l.trechos).sort((a, b) => a.x + a.w / 2 - (b.x + b.w / 2))
      const grupos: TrechoPdf[][] = []
      for (const t of itens) {
        const g = grupos.at(-1)
        const fimDoGrupo = g ? Math.max(...g.map((u) => u.x + u.w)) : -Infinity
        if (g && t.x <= fimDoGrupo - 2) g.push(t)
        else grupos.push([t])
      }
      colunas = grupos.map((g) => ({
        rotulo: [...g].sort((a, b) => a.y - b.y || a.x - b.x).map((t) => t.texto).join(' '),
        centro: g.reduce((s, t) => s + t.x + t.w / 2, 0) / g.length,
      }))
      if (!cabecalhoPosto) {
        tabela.push(colunas.map((c) => c.rotulo))
        cabecalhoPosto = true
      }
    }
    if (!colunas) continue
    const cols = colunas

    // Cada precatório ocupa uma faixa da página: a linha do número, a linha
    // central (ordem, datas) e, quando tem partes (superpreferência, credores),
    // uma linha por parte, tantas acima quanto abaixo da linha central.
    const fimDoCabecalho = bloco.length ? Math.max(...bloco.map((l) => l.y)) + 2 : -Infinity
    const dados = linhas.filter(
      (l) =>
        l.y > fimDoCabecalho &&
        /\d/.test(l.texto) &&
        !LINHA_DE_TOTAL.test(l.texto) &&
        !TITULO_DE_PAGINA.test(l.texto) &&
        !NUMERO_CNJ.test(l.texto),
    )
    const usadas = new Set<LinhaPdf>()
    const centroDe = (a: LinhaPdf) =>
      dados.find((l) => Math.abs(l.y - a.y) <= 7 && /\d{1,2}\/\d{1,2}\/\d{2}/.test(l.texto))?.y ?? a.y
    const faixas = ancoras.map((a, k) => {
      const c = centroDe(a)
      const proxima = ancoras[k + 1]
      const cProx = proxima ? centroDe(proxima) : Infinity
      const livres = () => dados.filter((l) => !usadas.has(l))
      const acima = livres().filter((l) => l.y < c - 6)
      const centro = livres().filter((l) => Math.abs(l.y - c) <= 6)
      const candidatas = livres().filter((l) => l.y > c + 6 && l.y < cProx - 6)
      const abaixo = proxima ? candidatas.slice(0, acima.length) : candidatas
      for (const l of [...acima, ...centro, ...abaixo]) usadas.add(l)
      return [a, ...acima, ...centro, ...abaixo]
    })

    faixas.forEach((faixa, k) => {
      const celulas = cols.map(() => [] as string[])
      for (const l of faixa.sort((p, q) => p.y - q.y)) {
        for (const t of l.trechos) {
          const centro = t.x + t.w / 2
          let c = 0
          for (let i = 1; i < cols.length; i++)
            if (Math.abs(cols[i].centro - centro) < Math.abs(cols[c].centro - centro)) c = i
          celulas[c].push(t.texto)
        }
      }
      const linha = celulas.map((c) => c.join('\n'))
      // O precatório que começa no fim de uma página e continua na seguinte
      // aparece duas vezes: junta as duas partes.
      const anterior = tabela.at(-1)
      const numero = (txt: string[]) => txt.join(' ').match(NUMERO_CNJ)?.[0]
      if (k === 0 && anterior && numero(anterior) && numero(anterior) === numero(linha)) {
        tabela[tabela.length - 1] = anterior.map((c, i) => {
          const extra = linha[i] ?? ''
          if (!extra || c.split('\n').includes(extra) && !TEM_DINHEIRO.test(extra)) return c
          return c ? `${c}\n${extra}` : extra
        })
      } else tabela.push(linha)
    })
  }
  return tabela
}

/* ------------------------------------------------------------------ */
/* Tabela → fila do ente                                                */
/* ------------------------------------------------------------------ */

type Coluna = 'loa' | 'apresentacao' | 'valor' | 'natureza' | 'preferencia' | 'ordem' | 'numero' | 'devedor'

/** Quem vem antes fica com a coluna em caso de dúvida. */
const PADROES: [Coluna, RegExp][] = [
  ['apresentacao', /apres|protocolo|autua/i],
  ['loa', /vencimento|proposta|exerc[ií]cio|ano.*or[cç]|or[cç]amento|\bloa\b/i],
  ['valor', /^(?!.*(pagamento|pago|pagar)).*valor/i],
  ['natureza', /natureza|tipo de cr[eé]dito/i],
  ['preferencia', /prefer|prioridade/i],
  ['ordem', /^\s*(ordem|ord\.?|posi[cç][aã]o|seq)/i],
  ['devedor', /devedor|entidade|ente\b/i],
  ['numero', /precat[oó]rio|processo|n[uú]mero/i],
]

function mapearCabecalho(celulas: string[]): Partial<Record<Coluna, number>> | null {
  const m: Partial<Record<Coluna, number>> = {}
  const usadas = new Set<number>()
  for (const [col, re] of PADROES) {
    const idx = celulas.findIndex((c, k) => !usadas.has(k) && c.length < 80 && re.test(c))
    if (idx >= 0) {
      m[col] = idx
      usadas.add(idx)
    }
  }
  // Número: a coluna do PRECATÓRIO, não a da RP nem a do processo de origem.
  const deOutra = (k: number) => Object.entries(m).some(([col, v]) => col !== 'numero' && v === k)
  const precat = celulas.findIndex((c, k) => /precat/i.test(c) && !/valor|apres|requisi|momento/i.test(c) && !deOutra(k))
  if (precat >= 0) m.numero = precat
  const ok = m.valor !== undefined && (m.numero !== undefined || m.loa !== undefined) && Object.keys(m).length >= 3
  return ok ? m : null
}

/** "ESTADO DO PARA" dentro de "ESTADO DO PARA - PA - POLICIA CIENTIFICA", mas não em "ESTADO DO PARANA". */
export function ehDoEnte(texto: string, ente: string): boolean {
  const e = normalizar(ente)
  if (!e) return true
  const t = normalizar(texto)
  const re = new RegExp(`(^|[^A-Z0-9])${e.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^A-Z0-9]|$)`)
  return re.test(t)
}

/**
 * Acha a linha de títulos, as colunas e os precatórios. Se o arquivo traz
 * vários devedores (por coluna "Devedor" ou por títulos de seção, como as
 * listas do TRF-1), fica só com os do ente informado.
 */
export function extrairFila(tabela: Tabela, ente: string): LeituraDaFila {
  const avisos: string[] = []
  let mapa: Partial<Record<Coluna, number>> | null = null
  let titulos: string[] = []
  let secao = ''
  const todos: ItemFila[] = []
  const devedores = new Set<string>()

  for (const linha of tabela) {
    const cab = mapearCabecalho(linha)
    if (cab) {
      mapa = cab
      titulos = linha
      continue
    }
    const preenchidas = [...new Set(linha.filter((c) => c.trim()))]
    if (preenchidas.length === 1 && !TEM_DINHEIRO.test(preenchidas[0]) && !NUMERO_CNJ.test(preenchidas[0]) && /[A-Za-zÀ-ú]{4}/.test(preenchidas[0])) {
      secao = preenchidas[0]
      continue
    }
    if (!mapa) continue
    const m: Partial<Record<Coluna, number>> = mapa
    const pegar = (c: Coluna) => (m[c] !== undefined ? linha[m[c] as number] ?? '' : '')
    const valor = somarValores(pegar('valor'))
    if (!valor) continue
    const numero = (pegar('numero').match(NUMERO_CNJ)?.[0] ?? pegar('numero')).trim()
    const apresentacao = lerData(pegar('apresentacao'))
    let loa = lerAno(pegar('loa'))
    if (loa === null && apresentacao) loa = loaPelaApresentacao(apresentacao)
    if (!numero && loa === null) continue
    const devedor = pegar('devedor') || secao
    if (devedor) devedores.add(devedor)
    todos.push({
      ordem: lerInteiro(pegar('ordem')) ?? todos.length + 1,
      numero,
      loa,
      apresentacao,
      valor,
      natureza: pegar('natureza').split('\n')[0] ?? '',
      preferencia: pegar('preferencia').replace(/\n/g, ' / '),
      devedor,
    })
  }
  if (!mapa) {
    return { itens: [], colunas: [], devedores: [], avisos: ['Não achei a linha de títulos da lista (com a coluna "Valor"). Confira se o arquivo é a lista de precatórios.'] }
  }

  let itens = todos
  const variosDevedores = new Set([...devedores].map((d) => normalizar(d).slice(0, 25))).size > 1
  if (variosDevedores && ente.trim()) {
    itens = todos.filter((i) => ehDoEnte(i.devedor, ente))
    if (!itens.length) avisos.push(`Nenhum precatório de "${ente}" neste arquivo. Ele traz outros devedores, como: ${[...devedores].slice(0, 6).join('; ')}.`)
  }
  // A ordem de pagamento segue o orçamento; dentro dele, a ordem da lista.
  itens = itens
    .map((i, k) => ({ i, k }))
    .sort((a, b) => (a.i.loa ?? 9999) - (b.i.loa ?? 9999) || a.i.ordem - b.i.ordem || a.k - b.k)
    .map(({ i }) => i)
  if (itens.some((i) => i.loa === null)) avisos.push('Alguns precatórios vieram sem o ano do orçamento e ficaram no fim da fila.')

  const usadas = (Object.values(mapa) as number[]).map((k) => titulos[k]).filter(Boolean)
  return { itens, colunas: usadas, devedores: [...devedores], avisos }
}

/* ------------------------------------------------------------------ */
/* RREO → RCL                                                           */
/* ------------------------------------------------------------------ */

/**
 * A RCL do RREO do 6º bimestre: a linha "Receita Corrente Líquida" do Anexo 14
 * (um valor só) ou, se não houver, o total de 12 meses do Anexo 3. Lê também o
 * ente, o exercício e o período da capa, para conferir se o arquivo é o certo.
 */
export function lerRreo(paginas: TrechoPdf[][]): LeituraDoRreo {
  const linhas = paginas.flatMap((p) => linhasDaPagina(p).map((l) => l.texto))
  const texto = linhas.join('\n')
  const exercicio = Number(/Exerc[ií]cio:?\s*(\d{4})/i.exec(texto)?.[1] ?? '') || null
  const periodo = /Per[ií]odo de refer[eê]ncia:?\s*([^\n]+)/i.exec(texto)?.[1]?.trim() ?? null
  let ente: string | null = null
  const iRel = linhas.findIndex((l) => /Relat[oó]rio Resumido/i.test(l))
  if (iRel >= 0) ente = linhas.slice(iRel + 1, iRel + 4).find((l) => /governo|munic[ií]pio|prefeitura|estado|distrito/i.test(l)) ?? null

  let rcl: Centavos | null = null
  for (const l of linhas) {
    if (!/^Receita Corrente L[ií]quida\b/i.test(l) || /ajustada|dedu|transfer/i.test(l)) continue
    const valores = l.match(DINHEIRO) ?? []
    if (valores.length === 1) {
      rcl = lerValor(valores[0])
      break
    }
  }
  if (rcl === null) {
    for (const l of linhas) {
      if (!/RECEITA CORRENTE L[IÍ]QUIDA\s*\(III\)/i.test(l)) continue
      const valores = l.match(DINHEIRO) ?? []
      if (valores.length >= 13) {
        rcl = lerValor(valores[12])
        break
      }
    }
  }
  return { rcl, ente, exercicio, periodo }
}

/* ------------------------------------------------------------------ */
/* Arquivo qualquer → fila                                              */
/* ------------------------------------------------------------------ */

/** Lê o arquivo da lista pelo tipo e devolve a tabela. */
export async function tabelaDeArquivo(arquivo: File): Promise<Tabela> {
  const nome = arquivo.name.toLowerCase()
  const bytes = await arquivo.arrayBuffer()
  if (nome.endsWith('.pdf')) return tabelaDePdf(await trechosDePdf(bytes))
  if (nome.endsWith('.xlsx')) return tabelaDeXlsx(bytes)
  // UTF-8 primeiro; se vier caractere quebrado, o arquivo é do Windows (latin-1).
  // A declaração de charset da página não serve: o navegador, ao salvar, grava
  // em UTF-8 e deixa o "iso-8859-15" do original.
  let texto = new TextDecoder('utf-8').decode(bytes)
  if (texto.includes('\uFFFD')) texto = new TextDecoder('windows-1252').decode(bytes)
  if (/<(table|tr|html)/i.test(texto.slice(0, 5000)) || nome.endsWith('.htm') || nome.endsWith('.html')) return tabelaDeHtml(texto)
  if (nome.endsWith('.xls')) {
    throw new Error('Esse .xls é do formato antigo do Excel. Abra no Excel e salve como .xlsx, ou copie a tabela e cole no campo de texto.')
  }
  return tabelaDeTexto(texto)
}
