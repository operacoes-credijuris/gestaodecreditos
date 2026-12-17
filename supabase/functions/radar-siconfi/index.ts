// RADAR DE PRECATÓRIOS: busca os dados públicos do ente devedor no SICONFI
// (Tesouro Nacional) para a tela do Radar (17/12/2026).
//
// O navegador não consegue consultar a API do SICONFI direto (ela não libera
// CORS para outros sites), então a tela manda para cá a lista de consultas e
// esta função as faz no servidor. Ela só aceita consultas à API de dados
// abertos do SICONFI, nos relatórios que o Radar usa, e junta as páginas
// (a API devolve no máximo 5.000 linhas por vez).
//
// Entrada: { pedidos: [{ chave, caminho }] }, em que `caminho` é o trecho
// depois de /ords/siconfi/tt/ (por exemplo, "rreo?an_exercicio=2025&...").
// Saída: { resultados: { [chave]: { itens } | { erro } } }.
import { corsHeaders, jsonResponse } from '../_shared/cors.ts'

const BASE = 'https://apidatalake.tesouro.gov.br/ords/siconfi/tt/'
const RELATORIOS = new Set(['entes', 'extrato_entregas', 'rreo', 'rgf', 'msc_orcamentaria', 'dca'])
/** Só letras, números e o que aparece numa consulta já codificada. */
const CAMINHO_SEGURO = /^[A-Za-z0-9_?=&%.\-+]+$/
const MAX_PEDIDOS = 90
const MAX_PAGINAS = 25
const SIMULTANEOS = 6

interface Pedido {
  chave: string
  caminho: string
}

interface Pagina {
  items?: unknown[]
  hasMore?: boolean
}

type Resultado = { itens: unknown[] } | { erro: string }

const esperar = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Uma página da API, com duas novas tentativas se ela falhar ou pedir calma. */
async function pagina(url: string): Promise<Pagina> {
  let ultimoErro = ''
  for (let tentativa = 0; tentativa < 3; tentativa++) {
    if (tentativa) await esperar(800 * tentativa)
    try {
      const resp = await fetch(url, { signal: AbortSignal.timeout(30000), headers: { accept: 'application/json' } })
      if (resp.ok) return (await resp.json()) as Pagina
      ultimoErro = `SICONFI respondeu ${resp.status}`
      if (resp.status < 500 && resp.status !== 429) break
    } catch (e) {
      ultimoErro = (e as Error).message
    }
  }
  throw new Error(ultimoErro || 'falha ao consultar o SICONFI')
}

async function consultar(caminho: string): Promise<unknown[]> {
  const relatorio = caminho.split('?')[0]
  if (!RELATORIOS.has(relatorio) || !CAMINHO_SEGURO.test(caminho)) {
    throw new Error('consulta não permitida')
  }
  const itens: unknown[] = []
  let deslocamento = 0
  for (let n = 0; n < MAX_PAGINAS; n++) {
    const url = `${BASE}${caminho}${caminho.includes('?') ? '&' : '?'}offset=${deslocamento}`
    const p = await pagina(url)
    const lote = p.items ?? []
    itens.push(...lote)
    if (!p.hasMore || lote.length === 0) break
    deslocamento += lote.length
  }
  return itens
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })

  try {
    const corpo = (await req.json()) as { pedidos?: Pedido[] }
    const pedidos = Array.isArray(corpo.pedidos) ? corpo.pedidos : []
    if (!pedidos.length) return jsonResponse({ error: 'Nenhuma consulta enviada.' }, 400)
    if (pedidos.length > MAX_PEDIDOS) return jsonResponse({ error: `No máximo ${MAX_PEDIDOS} consultas por vez.` }, 400)

    const resultados: Record<string, Resultado> = {}
    let proximo = 0
    async function trabalhador() {
      while (proximo < pedidos.length) {
        const { chave, caminho } = pedidos[proximo++]
        try {
          resultados[String(chave)] = { itens: await consultar(String(caminho)) }
        } catch (e) {
          resultados[String(chave)] = { erro: (e as Error).message }
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(SIMULTANEOS, pedidos.length) }, trabalhador))
    return jsonResponse({ resultados })
  } catch (err) {
    return jsonResponse({ error: (err as Error).message }, 500)
  }
})
