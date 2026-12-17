// RADAR DE PRECATÓRIOS — a versão simples (17/12/2026, pedido da operação).
//
// Uma tela só, em passos: o que se quer saber (com a busca automática dos
// dados públicos do ente no SICONFI), os documentos (com o caminho para baixar
// cada um), os ajustes, a resposta, o que falta e a defesa técnica. A resposta
// é a data em que o dinheiro do ente chega a um precatório, ou a um orçamento
// (LOA). Os arquivos são lidos no próprio navegador; só a busca no SICONFI
// passa pela função `radar-siconfi` do Supabase.

import { useMemo, useRef, useState, type ReactNode } from 'react'
import { AlertTriangle, CheckCircle2, Circle, ClipboardCopy, Download, FileUp, Plus, Search, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { Card, CardBody, CardHeader } from '@/components/ui/Card'
import { Field, Input, Select, Textarea } from '@/components/ui/Field'
import { Badge } from '@/components/ui/Badge'
import { copiarTexto } from '@/lib/copiar'
import { cn } from '@/lib/cn'
import {
  ehDoEnte,
  extrairFila,
  lerRreo,
  lerValor,
  tabelaDeArquivo,
  tabelaDeTexto,
  trechosDePdf,
  type LeituraDoRreo,
  type Tabela,
} from './leitura'
import {
  agruparPorNumero,
  buscarPrecatorio,
  data,
  diagnosticar,
  enquadrar,
  filaManual,
  mesAno,
  mesesAposPrazo,
  porcento,
  preverLoa,
  preverPrecatorio,
  reais,
  reaisCurto,
  simular,
  type Fila,
  type MesAno,
  type Premissas,
  type PrevisaoLoa,
  type PrevisaoPrecatorio,
} from './calculo'
import { defesaEmTexto, defesaEmWord, montarDefesa, type Secao } from './defesa'
import { montarPendencias, PainelDePendencias } from './pendencias'
import {
  calendarioDaLinha,
  candidatos,
  dotacaoDaLinha,
  fichaEc136,
  levantarDadosPublicos,
  linhaAutomatica,
  listarEntes,
  mesSugerido,
  rotuloDoEnte,
  type DadosPublicos,
  type EnteSiconfi,
} from './dadosPublicos'
import { PainelDadosPublicos } from './PainelDadosPublicos'
import { medirSuperpreferencias, montarEstresse, parteDaLista, ritmoHistorico } from './estresse'

/* ------------------------------------------------------------------ */
/* Estado                                                               */
/* ------------------------------------------------------------------ */

type Consulta = 'precatorio' | 'loa'
type Modo = 'arquivo' | 'colar' | 'manual'

interface LinhaDigitada {
  loa: string
  valor: string
}

interface Lista {
  id: string
  tribunal: string
  modo: Modo
  arquivo: string
  tabela: Tabela | null
  erro: string
  lendo: boolean
  texto: string
  linhas: LinhaDigitada[]
  alvoNaLista: boolean
  alvoLoa: string
  alvoValor: string
  alvoPosicao: string
  alvoQuantidade: string
  alvoAFrente: string
}

let sequencia = 0
function novaLista(tribunal = ''): Lista {
  sequencia += 1
  return {
    id: `lista-${sequencia}`,
    tribunal,
    modo: 'arquivo',
    arquivo: '',
    tabela: null,
    erro: '',
    lendo: false,
    texto: '',
    linhas: [{ loa: '', valor: '' }],
    alvoNaLista: true,
    alvoLoa: '',
    alvoValor: '',
    alvoPosicao: '',
    alvoQuantidade: '',
    alvoAFrente: '',
  }
}

function hoje(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

const MESES = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro']

const inteiro = (s: string): number | null => {
  const n = Number(s.replace(/\D/g, ''))
  return s.trim() && Number.isFinite(n) && n > 0 ? n : null
}

const emReais = (c: number) => (c / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

/* ------------------------------------------------------------------ */
/* Pedaços de tela                                                      */
/* ------------------------------------------------------------------ */

function Passo({ numero, titulo, descricao, children }: { numero: number; titulo: string; descricao?: ReactNode; children: ReactNode }) {
  return (
    <Card>
      <CardHeader
        title={
          <span className="flex items-center gap-s2">
            <span className="inline-flex h-[24px] w-[24px] items-center justify-center rounded-full bg-marca text-xs font-semibold text-white">
              {numero}
            </span>
            {titulo}
          </span>
        }
        description={descricao}
      />
      <CardBody className="space-y-s4">{children}</CardBody>
    </Card>
  )
}

function ComoBaixar({ titulo, children }: { titulo: string; children: ReactNode }) {
  return (
    <details className="rounded-campo border border-borda bg-superficie-2 px-s3 py-s2">
      <summary className="cursor-pointer text-sm font-medium text-marca-texto">{titulo}</summary>
      <div className="mt-s2 space-y-s2 text-corpo text-texto-2">{children}</div>
    </details>
  )
}

function Passos({ children }: { children: ReactNode }) {
  return <ol className="list-decimal space-y-s1 pl-s5">{children}</ol>
}

function Link({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className="break-all text-marca-texto underline">
      {children}
    </a>
  )
}

function Aviso({ children, tom = 'aviso' }: { children: ReactNode; tom?: 'aviso' | 'perigo' }) {
  return (
    <div
      className={cn(
        'flex items-start gap-s2 rounded-campo border px-s3 py-s2 text-corpo',
        tom === 'aviso' ? 'border-aviso-borda bg-aviso-fundo text-aviso' : 'border-perigo-borda bg-perigo-fundo text-perigo',
      )}
    >
      <AlertTriangle className="mt-[2px] h-[16px] w-[16px] shrink-0" />
      <div>{children}</div>
    </div>
  )
}

function Segmentado<T extends string>({ valor, opcoes, mudar }: { valor: T; opcoes: [T, string][]; mudar: (v: T) => void }) {
  return (
    <div className="flex flex-wrap gap-s2">
      {opcoes.map(([v, rotulo]) => (
        <Button key={v} size="sm" variant={v === valor ? 'primary' : 'secondary'} onClick={() => mudar(v)}>
          {rotulo}
        </Button>
      ))}
    </div>
  )
}

function BotaoDeArquivo({ aceita, rotulo, lendo, escolher }: { aceita: string; rotulo: string; lendo: boolean; escolher: (f: File) => void }) {
  const ref = useRef<HTMLInputElement>(null)
  return (
    <>
      <input
        ref={ref}
        type="file"
        accept={aceita}
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0]
          if (f) escolher(f)
          e.target.value = ''
        }}
      />
      <Button variant="secondary" icon={<FileUp className="h-[16px] w-[16px]" />} loading={lendo} onClick={() => ref.current?.click()}>
        {rotulo}
      </Button>
    </>
  )
}

function ItemDoChecklist({ feito, opcional, titulo, detalhe }: { feito: boolean; opcional?: boolean; titulo: string; detalhe: string }) {
  return (
    <li className="flex items-start gap-s2">
      {feito ? (
        <CheckCircle2 className="mt-[2px] h-[16px] w-[16px] shrink-0 text-sucesso" />
      ) : (
        <Circle className="mt-[2px] h-[16px] w-[16px] shrink-0 text-texto-3" />
      )}
      <div>
        <span className="font-medium text-texto">{titulo}</span>
        {opcional && <span className="text-texto-3"> (opcional)</span>}
        <span className="text-texto-2"> — {detalhe}</span>
      </div>
    </li>
  )
}

function SeloDoPrazo({ d, loa }: { d: MesAno | null; loa: number | null }) {
  if (loa === null) return null
  const m = mesesAposPrazo(d, loa)
  if (m === null) return <Badge tone="red">Não alcança em 30 anos</Badge>
  if (m === 0) return <Badge tone="green">Dentro do prazo (31/12/{loa})</Badge>
  return <Badge tone={m <= 6 ? 'yellow' : 'red'}>{m} {m === 1 ? 'mês' : 'meses'} depois do prazo (31/12/{loa})</Badge>
}

function Data({ rotulo, d, loa }: { rotulo: string; d: MesAno | null; loa: number | null }) {
  return (
    <div className="rounded-campo border border-borda bg-superficie-2 px-s4 py-s3">
      <div className="text-xs text-texto-3">{rotulo}</div>
      <div className="font-display text-2xl font-semibold text-texto">{mesAno(d)}</div>
      <div className="mt-s1">
        <SeloDoPrazo d={d} loa={loa} />
      </div>
    </div>
  )
}

function Dado({ rotulo, valor }: { rotulo: string; valor: ReactNode }) {
  return (
    <div>
      <div className="text-xs text-texto-3">{rotulo}</div>
      <div className="text-corpo font-medium text-texto">{valor}</div>
    </div>
  )
}

function SecaoDaDefesa({ s }: { s: Secao }) {
  return (
    <section className="space-y-s2">
      <h4 className="text-corpo font-semibold text-texto">{s.titulo}</h4>
      {s.paragrafos.map((p, k) => (
        <p key={k} className="text-corpo text-texto-2">
          {p}
        </p>
      ))}
      {s.itens && (
        <ul className="list-disc space-y-s1 pl-s5 text-corpo text-texto-2">
          {s.itens.map((i, k) => (
            <li key={k}>{i}</li>
          ))}
        </ul>
      )}
      {s.tabela && (
        <div className="overflow-x-auto">
          <table className="w-full text-corpo">
            <thead>
              <tr className="bg-superficie-2 text-left">
                {s.tabela.cabecalho.map((c, k) => (
                  <th key={k} className="border-b border-borda px-s2 py-s1 font-medium text-texto">
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {s.tabela.linhas.map((l, k) => (
                <tr key={k}>
                  {l.map((c, j) => (
                    <td key={j} className="border-b border-borda px-s2 py-s1 text-texto-2">
                      {c}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}

/* ------------------------------------------------------------------ */
/* A tela                                                               */
/* ------------------------------------------------------------------ */

export default function RadarSimples() {
  const [ente, setEnte] = useState('')
  const [consulta, setConsulta] = useState<Consulta>('precatorio')
  const [numero, setNumero] = useState('')
  const [loaTexto, setLoaTexto] = useState('')

  const [rreo, setRreo] = useState<{ arquivo: string; leitura: LeituraDoRreo } | null>(null)
  const [rreoLendo, setRreoLendo] = useState(false)
  const [rreoErro, setRreoErro] = useState('')
  const [rclTexto, setRclTexto] = useState('')

  const [listas, setListas] = useState<Lista[]>(() => [novaLista()])
  const [dataReferencia, setDataReferencia] = useState(hoje)
  const [mesInicio, setMesInicio] = useState(1)
  const [mesInformado, setMesInformado] = useState(false)
  const [pagamentoTexto, setPagamentoTexto] = useState('')
  const [mensagem, setMensagem] = useState('')

  // Busca automática no SICONFI
  const [opcoesEnte, setOpcoesEnte] = useState<EnteSiconfi[]>([])
  const [enteEscolhido, setEnteEscolhido] = useState('')
  const [buscando, setBuscando] = useState(false)
  const [progresso, setProgresso] = useState('')
  const [erroBusca, setErroBusca] = useState('')
  const [publicos, setPublicos] = useState<DadosPublicos | null>(null)
  const [linha, setLinha] = useState('todas')
  const [aplicados, setAplicados] = useState<string[]>([])
  const [superTexto, setSuperTexto] = useState('')
  const [contexto, setContexto] = useState('')

  const atualizar = (id: string, mudanca: Partial<Lista>) =>
    setListas((ls) => ls.map((l) => (l.id === id ? { ...l, ...mudanca } : l)))

  async function lerRreoDoArquivo(arquivo: File) {
    setRreoLendo(true)
    setRreoErro('')
    try {
      const leitura = lerRreo(await trechosDePdf(await arquivo.arrayBuffer()))
      setRreo({ arquivo: arquivo.name, leitura })
      if (leitura.rcl) setRclTexto(emReais(leitura.rcl))
      else setRreoErro('Não achei a Receita Corrente Líquida neste PDF. Confira se é o RREO do 6º bimestre, ou digite a RCL abaixo.')
    } catch {
      setRreoErro('Não consegui ler este arquivo. Ele precisa ser o PDF do RREO baixado do SICONFI.')
    } finally {
      setRreoLendo(false)
    }
  }

  async function buscarDados(e: EnteSiconfi) {
    setBuscando(true)
    setErroBusca('')
    setOpcoesEnte([])
    try {
      const d = await levantarDadosPublicos(e, anoRef, setProgresso)
      setPublicos(d)
      const l = linhaAutomatica(d)
      setLinha(l)
      const feito: string[] = []
      if (d.rclAnterior) {
        setRclTexto(emReais(d.rclAnterior))
        feito.push(`RCL de ${anoRef - 1} (${reaisCurto(d.rclAnterior)})`)
      }
      const sugerido = mesSugerido(calendarioDaLinha(d, l))
      if (sugerido) {
        setMesInicio(sugerido.mes)
        setMesInformado(true)
        feito.push(`mês em que o ente começa a pagar: ${MESES[sugerido.mes - 1].toLowerCase()}, como em ${sugerido.ano}`)
      }
      setAplicados(feito)
    } catch (err) {
      setErroBusca(err instanceof Error ? err.message : 'A busca no SICONFI falhou.')
    } finally {
      setBuscando(false)
      setProgresso('')
    }
  }

  async function procurarEnte() {
    setErroBusca('')
    setOpcoesEnte([])
    setBuscando(true)
    setProgresso('Procurando o ente no SICONFI…')
    try {
      const achados = candidatos(await listarEntes(), ente)
      if (!achados.length) {
        setErroBusca(`Não achei "${ente.trim()}" na lista de entes do SICONFI. Escreva como "Estado do Pará" ou "São Francisco do Sul - SC".`)
      } else if (achados.length === 1) {
        await buscarDados(achados[0])
      } else {
        setOpcoesEnte(achados)
        setEnteEscolhido(String(achados[0].cod_ibge))
      }
    } catch (err) {
      setErroBusca(err instanceof Error ? err.message : 'A busca no SICONFI falhou.')
    } finally {
      setBuscando(false)
      setProgresso('')
    }
  }

  function mudarLinha(l: string) {
    setLinha(l)
    if (!publicos) return
    const sugerido = mesSugerido(calendarioDaLinha(publicos, l))
    if (sugerido) {
      setMesInicio(sugerido.mes)
      setMesInformado(true)
    }
  }

  async function lerListaDoArquivo(id: string, arquivo: File) {
    atualizar(id, { lendo: true, erro: '', arquivo: arquivo.name, tabela: null })
    try {
      atualizar(id, { tabela: await tabelaDeArquivo(arquivo), lendo: false })
    } catch (e) {
      atualizar(id, { lendo: false, erro: e instanceof Error ? e.message : 'Não consegui ler este arquivo.' })
    }
  }

  /* As listas viram filas (de novo a cada mudança do ente ou da consulta). */
  const lidas = useMemo(
    () =>
      listas.map((l) => {
        const tribunal = l.tribunal.trim() || 'Tribunal'
        if (l.modo === 'manual') {
          const linhas = l.linhas
            .map((x) => ({ loa: inteiro(x.loa) ?? 0, valor: lerValor(x.valor) ?? 0 }))
            .filter((x) => x.loa >= 2000 && x.loa <= 2100 && x.valor > 0)
          const loaAlvo = inteiro(l.alvoLoa)
          const valorAlvo = lerValor(l.alvoValor)
          const usaAlvo = consulta === 'precatorio' && l.alvoNaLista && numero.trim() !== ''
          const alvo =
            usaAlvo && loaAlvo && valorAlvo
              ? {
                  numero: numero.trim(),
                  loa: loaAlvo,
                  valor: valorAlvo,
                  aFrente: l.alvoAFrente.trim() ? lerValor(l.alvoAFrente) : null,
                  posicao: inteiro(l.alvoPosicao),
                  quantidade: inteiro(l.alvoQuantidade),
                }
              : null
          const r = filaManual(linhas, alvo)
          const avisos = [...r.avisos]
          if (usaAlvo && !alvo) avisos.push('Para achar o precatório nesta lista, informe o orçamento e o valor dele.')
          const fila: Fila = {
            id: l.id,
            tribunal,
            arquivo: 'lançada à mão',
            itens: r.itens,
            manual: { posicao: alvo?.posicao ?? null, quantidade: alvo?.quantidade ?? null },
          }
          return { lista: l, fila, avisos, colunas: [] as string[] }
        }
        const tabela = l.modo === 'colar' ? (l.texto.trim() ? tabelaDeTexto(l.texto) : null) : l.tabela
        if (!tabela) return { lista: l, fila: { id: l.id, tribunal, arquivo: l.arquivo, itens: [] } as Fila, avisos: [] as string[], colunas: [] as string[] }
        const r = extrairFila(tabela, ente)
        const fila: Fila = { id: l.id, tribunal, arquivo: l.modo === 'colar' ? 'lista colada' : l.arquivo, itens: r.itens }
        return { lista: l, fila, avisos: r.avisos, colunas: r.colunas }
      }),
    [listas, ente, consulta, numero],
  )

  const filas = useMemo(() => lidas.map((x) => x.fila).filter((f) => f.itens.length > 0), [lidas])
  const rcl = lerValor(rclTexto)
  const pagamentoAnual = pagamentoTexto.trim() ? lerValor(pagamentoTexto) : null
  const anoRef = Number(dataReferencia.slice(0, 4)) || new Date().getFullYear()

  const premissas: Premissas = useMemo(
    () => ({ dataReferencia: dataReferencia || hoje(), rcl, mesInicio, pagamentoAnual }),
    [dataReferencia, rcl, mesInicio, pagamentoAnual],
  )

  const resultado = useMemo(() => {
    if (!filas.length) return null
    const base = simular(filas, premissas, 'base')
    const conservador = simular(filas, premissas, 'conservador')
    const diagnosticos = filas.map((f) => diagnosticar(f, anoRef))
    const mora = diagnosticos.reduce((s, d) => s + d.emMora, 0)
    const enq = enquadrar(mora, premissas.rcl)
    let precatorio: PrevisaoPrecatorio | null = null
    let grupos = 0
    let loa: PrevisaoLoa | null = null
    if (consulta === 'precatorio') {
      const g = agruparPorNumero(buscarPrecatorio(filas, numero))
      grupos = g.length
      if (g.length) precatorio = preverPrecatorio(g[0], base, conservador)
    } else {
      const ano = inteiro(loaTexto)
      if (ano) loa = preverLoa(filas, ano, base, conservador)
    }
    return { base, conservador, diagnosticos, enq, precatorio, grupos, loa }
  }, [filas, premissas, consulta, numero, loaTexto, anoRef])

  const calendario = useMemo(() => (publicos ? calendarioDaLinha(publicos, linha) : []), [publicos, linha])
  const dotacao = useMemo(() => (publicos ? dotacaoDaLinha(publicos, linha) : []), [publicos, linha])
  const ficha = useMemo(() => (publicos ? fichaEc136(publicos) : null), [publicos])

  /* Teste de estresse e ritmo histórico (só para um precatório). */
  const analise = useMemo(() => {
    const pr = resultado?.precatorio
    if (!resultado || !pr || pr.loa === null) return { estresse: null, ritmo: null, medida: null }
    const loa = pr.loa
    const medida = medirSuperpreferencias(pr.fila, loa - 1)
    const digitado = superTexto.trim() ? Number(superTexto.replace(',', '.').replace('%', '')) : null
    const informado = digitado !== null && Number.isFinite(digitado) && digitado >= 0 && digitado <= 100 ? digitado / 100 : null
    const fracao = informado ?? medida?.fracao ?? 0.3
    const origem =
      informado !== null
        ? 'percentual informado pela análise'
        : medida
          ? `a parte das superpreferências no orçamento de ${loa - 1} da lista do ${pr.fila.tribunal}`
          : 'referência de 30%, porque a lista não diz quais são as superpreferências'
    const estresse = montarEstresse(filas, pr.partes, premissas, fracao, origem)
    const emDia = !resultado.diagnosticos.some((d) => d.anosDeAtraso > 0)
    const ritmo =
      emDia && calendario.length
        ? ritmoHistorico(calendario, pr.aFrenteNaLoa + pr.valorTotal, estresse ? estresse.passam : null, parteDaLista(filas, pr.fila, loa))
        : null
    return { estresse, ritmo, medida }
  }, [resultado, filas, premissas, superTexto, calendario])

  const defesa = useMemo(() => {
    if (!resultado || (!resultado.precatorio && !resultado.loa)) return null
    const nomeEnte = ente.trim() || 'Ente devedor'
    const titulo = resultado.precatorio
      ? `Nota técnica — precatório ${resultado.precatorio.item.numero} (${nomeEnte})`
      : `Nota técnica — orçamento de ${resultado.loa?.loa} (${nomeEnte})`
    const secoes = montarDefesa({
      ente: ente.trim(),
      precatorio: resultado.precatorio,
      loa: resultado.loa,
      filas,
      diagnosticos: resultado.diagnosticos,
      premissas,
      rreo: rreo?.leitura ?? null,
      base: resultado.base,
      conservador: resultado.conservador,
      publicos: publicos && ficha ? { dados: publicos, linha, calendario, ficha, dotacao } : null,
      estresse: analise.estresse,
      ritmo: analise.ritmo,
      contexto,
    })
    return { titulo, secoes }
  }, [resultado, ente, rreo, filas, premissas, publicos, ficha, linha, calendario, dotacao, analise, contexto])

  const pendencias = useMemo(() => {
    if (!resultado) return []
    return montarPendencias({
      consulta,
      ente,
      dataReferencia: premissas.dataReferencia,
      hoje: hoje(),
      temRcl: !!premissas.rcl,
      exercicioDoRreo: rreo?.leitura.exercicio ?? null,
      listas: lidas.filter((x) => x.fila.itens.length > 0).map((x) => ({ tribunal: x.fila.tribunal, manual: x.lista.modo === 'manual' })),
      aFrenteEstimado: lidas.some(
        (x) => x.lista.modo === 'manual' && consulta === 'precatorio' && x.lista.alvoNaLista && !x.lista.alvoAFrente.trim() && x.fila.itens.length > 0,
      ),
      precatorio: resultado.precatorio,
      loa: resultado.precatorio?.loa ?? resultado.loa?.loa ?? null,
      mesInformado,
      pagamentoInformado: premissas.pagamentoAnual !== null,
      atrasado: resultado.diagnosticos.some((d) => d.anosDeAtraso > 0),
      dadosPublicos: !!publicos,
      linhaComRpv: linha === 'todas',
      dotacaoDoAno: dotacao.some((x) => x.ano === (resultado.precatorio?.loa ?? resultado.loa?.loa)),
    })
  }, [resultado, consulta, ente, premissas, rreo, lidas, mesInformado, publicos, linha, dotacao])

  async function copiarDefesa() {
    if (!defesa) return
    const ok = await copiarTexto(defesaEmTexto(defesa.titulo, defesa.secoes))
    setMensagem(ok ? 'Texto copiado. É só colar no e-mail ou no documento.' : 'O navegador não deixou copiar. Use o botão do Word.')
  }

  async function baixarWord() {
    if (!defesa) return
    const blob = await defesaEmWord(defesa.titulo, defesa.secoes)
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    const nome = (resultado?.precatorio?.item.numero ?? `loa-${resultado?.loa?.loa ?? ''}`).replace(/[^\w.-]+/g, '-')
    a.download = `nota-tecnica-${nome}.docx`
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 2000)
  }

  /* Conferências do RREO */
  const avisosRreo: string[] = []
  if (rreo?.leitura.ente && ente.trim() && !ehDoEnte(rreo.leitura.ente, ente)) {
    avisosRreo.push(`O RREO é de "${rreo.leitura.ente}". Confira se é o mesmo ente da consulta.`)
  }
  if (rreo?.leitura.exercicio && rreo.leitura.exercicio !== anoRef - 1) {
    avisosRreo.push(`O RREO é do exercício de ${rreo.leitura.exercicio}. O teto da EC 136 usa a RCL do ano anterior (${anoRef - 1}).`)
  }

  const filaDoTj = lidas[0]?.fila
  const outrasFilas = lidas.slice(1).map((x) => x.fila).filter((f) => f.itens.length > 0)
  const somaDe = (f: Fila) => f.itens.reduce((t, i) => t + i.valor, 0)

  return (
    <div className="space-y-s4">
      {/* 1. O que você quer saber */}
      <Passo numero={1} titulo="O que você quer saber" descricao="O ente devedor e o precatório (ou o orçamento) a consultar.">
        <div className="grid gap-s4 md:grid-cols-2">
          <Field label="Ente devedor" hint='Como aparece nas listas: "Estado do Pará", "São Francisco do Sul".' required>
            <Input value={ente} onChange={(e) => setEnte(e.target.value)} placeholder="Estado do Pará" />
          </Field>
          <Field label="Quero saber quando paga">
            <Segmentado<Consulta>
              valor={consulta}
              mudar={setConsulta}
              opcoes={[
                ['precatorio', 'Um precatório'],
                ['loa', 'Um orçamento (LOA)'],
              ]}
            />
          </Field>
          {consulta === 'precatorio' ? (
            <Field label="Número do precatório" hint="Com ou sem pontos. Serve também o começo do número.">
              <Input value={numero} onChange={(e) => setNumero(e.target.value)} placeholder="0825028-62.2026.8.14.0000" />
            </Field>
          ) : (
            <Field label="Ano do orçamento (LOA)" hint="Ex.: 2027 — os precatórios que o ente deve pagar em 2027.">
              <Input value={loaTexto} onChange={(e) => setLoaTexto(e.target.value)} placeholder="2027" inputMode="numeric" />
            </Field>
          )}
        </div>
        <div className="space-y-s3 rounded-campo bg-superficie-2 p-s3">
          <div className="flex flex-wrap items-center gap-s3">
            <Button icon={<Search className="h-[16px] w-[16px]" />} loading={buscando} disabled={!ente.trim()} onClick={procurarEnte}>
              Buscar dados públicos do ente
            </Button>
            <span className="text-xs text-texto-3">
              {progresso || 'RCL, dívida, pagamentos de precatórios mês a mês e a ficha EC 136, direto do SICONFI (Tesouro Nacional).'}
            </span>
          </div>
          {opcoesEnte.length > 0 && (
            <div className="flex flex-wrap items-end gap-s3">
              <Field label="Achei mais de um ente com esse nome. Qual é?" className="min-w-[260px] flex-1">
                <Select value={enteEscolhido} onChange={(e) => setEnteEscolhido(e.target.value)}>
                  {opcoesEnte.map((e) => (
                    <option key={e.cod_ibge} value={String(e.cod_ibge)}>
                      {rotuloDoEnte(e)}
                    </option>
                  ))}
                </Select>
              </Field>
              <Button
                variant="secondary"
                onClick={() => {
                  const e = opcoesEnte.find((x) => String(x.cod_ibge) === enteEscolhido)
                  if (e) void buscarDados(e)
                }}
              >
                Buscar este
              </Button>
            </div>
          )}
          {erroBusca && <Aviso tom="perigo">{erroBusca}</Aviso>}
        </div>
        {publicos && ficha && (
          <PainelDadosPublicos
            dados={publicos}
            linha={linha}
            mudarLinha={mudarLinha}
            calendario={calendario}
            dotacao={dotacao}
            ficha={ficha}
            aplicados={aplicados}
          />
        )}
      </Passo>

      {/* 2. Documentos */}
      <Passo numero={2} titulo="Documentos" descricao="Suba os arquivos abaixo. Em cada um há o caminho para baixar.">
        <ul className="space-y-s1 text-corpo">
          <ItemDoChecklist
            feito={!!rcl}
            titulo="RREO do 6º bimestre do ano anterior"
            detalhe={
              rcl
                ? `RCL ${reaisCurto(rcl)}${publicos?.rclAnterior && !rreo ? ', pela busca automática (não precisa subir)' : ''}`
                : 'dele sai a Receita Corrente Líquida, que define o teto da EC 136 (a busca automática do passo 1 já traz)'
            }
          />
          <ItemDoChecklist
            feito={!!filaDoTj?.itens.length}
            titulo="Lista de precatórios do Tribunal de Justiça"
            detalhe={filaDoTj?.itens.length ? `${reaisCurto(somaDe(filaDoTj))} na fila` : 'mostra de que ano o ente está pagando e a posição do precatório'}
          />
          <ItemDoChecklist
            feito={outrasFilas.length > 0}
            opcional
            titulo="Listas do TRT e do TRF"
            detalhe={
              outrasFilas.length
                ? outrasFilas.map((f) => `${f.tribunal} ${reaisCurto(somaDe(f))}`).join(' · ')
                : 'precatórios trabalhistas e federais contra o mesmo ente; entram na conta do teto'
            }
          />
        </ul>

        {/* RREO */}
        <div className="space-y-s3 rounded-cartao border border-borda p-s4">
          <div className="text-corpo font-semibold text-texto">RREO do 6º bimestre (PDF)</div>
          <ComoBaixar titulo="Como baixar o RREO no SICONFI">
            <Passos>
              <li>
                Abra <Link href="https://siconfi.tesouro.gov.br/siconfi/pages/public/declaracao/declaracao_list.jsf">a consulta de declarações do SICONFI</Link>{' '}
                (pelo menu: ☰ → Consultas → Declarações → Homologadas no Siconfi).
              </li>
              <li>Esfera: <b>Estadual/Distrital</b> para estado, <b>Municipal</b> para município.</li>
              <li>Ente: digite o começo do nome e clique no certo. Cuidado com nomes parecidos (Pará, Paraná, Paraíba).</li>
              <li>Poder: <b>Executivo</b>. Órgão: digite uma letra e escolha o governo do estado ou a prefeitura.</li>
              <li>Exercício: o <b>ano anterior</b> (para consultas de {anoRef}, o de {anoRef - 1}). Clique em Consultar e faça a verificação de imagens.</li>
              <li>Na lista, baixe o PDF do <b>RREO do 6º bimestre</b> e suba aqui.</li>
            </Passos>
          </ComoBaixar>
          <div className="flex flex-wrap items-center gap-s3">
            <BotaoDeArquivo aceita=".pdf" rotulo={rreo ? 'Trocar o RREO' : 'Subir o RREO (PDF)'} lendo={rreoLendo} escolher={lerRreoDoArquivo} />
            {rreo && (
              <span className="text-corpo text-texto-2">
                {rreo.arquivo}
                {rreo.leitura.ente ? ` · ${rreo.leitura.ente}` : ''}
                {rreo.leitura.exercicio ? ` · exercício ${rreo.leitura.exercicio}` : ''}
              </span>
            )}
          </div>
          {rreoErro && <Aviso tom="perigo">{rreoErro}</Aviso>}
          {avisosRreo.map((a) => (
            <Aviso key={a}>{a}</Aviso>
          ))}
          <Field label="Receita Corrente Líquida (RCL) do ano anterior, em R$" hint="Preenchida pela busca automática ou pelo RREO. Dá para digitar, se você já tiver o número.">
            <Input value={rclTexto} onChange={(e) => setRclTexto(e.target.value)} placeholder="44.705.086.000,08" inputMode="decimal" className="max-w-[320px]" />
          </Field>
        </div>

        {/* Onde achar as listas */}
        <ComoBaixar titulo="Onde achar as listas de precatórios">
          <p className="font-medium text-texto">Tribunal de Justiça (TJ)</p>
          <Passos>
            <li>No site do TJ, procure <b>Precatórios → Lista cronológica</b> (ou "ordem cronológica").</li>
            <li>Escolha o ente devedor e baixe em <b>Excel</b> ou <b>PDF</b>.</li>
            <li>
              Excel antigo (.xls) que não abre aqui: abra no Excel, aperte <b>Ctrl+A</b> e <b>Ctrl+C</b> e cole na opção <b>Colar a lista</b>.
            </li>
            <li>
              Painel que não deixa baixar (como o <Link href="https://app.powerbi.com/view?r=eyJrIjoiYWVkMTBlNDYtMjU2ZC00MGZlLTg2MzEtN2E4NDFiMjhhZjk1IiwidCI6IjVmNmZkMTFlLWNkZjUtNDVhNS05MzM4LWI1MDFkY2VmZWFiNSJ9">painel do TJPA</Link>): use <b>Lançar os totais</b>, com o total de cada orçamento e a posição do precatório.
            </li>
          </Passos>
          <p className="font-medium text-texto">TRT (exemplo: TRT-8, Pará e Amapá)</p>
          <Passos>
            <li>
              Abra <Link href="https://www.trt8.jus.br/precatorios">trt8.jus.br/precatorios</Link> e clique em <b>Lista de Prioridades e de Ordem Cronológica</b>.
            </li>
            <li>Em Devedor, digite o nome e escolha o ente (DETRAN, UEPA e outros órgãos aparecem como devedores separados).</li>
            <li>Clique em <b>Buscar</b> e depois em <b>Gerar PDF</b>. Suba o PDF aqui.</li>
          </Passos>
          <p className="font-medium text-texto">TRF-1</p>
          <Passos>
            <li>
              Abra <Link href="https://www.trf1.jus.br/trf1/processual/rpv-e-precatorios">a página de RPV e precatórios do TRF-1</Link> e desça até <b>Precatórios de entes subnacionais</b>.
            </li>
            <li>Abra a proposta do próximo ano e a dívida consolidada. Em cada uma, salve a página (Ctrl+S) e suba o arquivo .htm.</li>
          </Passos>
        </ComoBaixar>

        {/* As listas */}
        {lidas.map(({ lista: l, fila, avisos, colunas }, k) => {
          const porLoa = diagnosticar(fila, anoRef).porLoa
          return (
            <div key={l.id} className="space-y-s3 rounded-cartao border border-borda p-s4">
              <div className="flex flex-wrap items-end justify-between gap-s3">
                <Field label={k === 0 ? 'Lista do Tribunal de Justiça' : 'Lista de outro tribunal'} className="min-w-[220px] flex-1">
                  <Input
                    value={l.tribunal}
                    onChange={(e) => atualizar(l.id, { tribunal: e.target.value })}
                    placeholder={k === 0 ? 'Nome do tribunal (ex.: TJPA)' : 'Nome do tribunal (ex.: TRT-8)'}
                  />
                </Field>
                {k > 0 && (
                  <Button variant="ghost" size="sm" icon={<Trash2 className="h-[14px] w-[14px]" />} onClick={() => setListas((ls) => ls.filter((x) => x.id !== l.id))}>
                    Tirar esta lista
                  </Button>
                )}
              </div>
              <Segmentado<Modo>
                valor={l.modo}
                mudar={(modo) => atualizar(l.id, { modo })}
                opcoes={[
                  ['arquivo', 'Subir arquivo'],
                  ['colar', 'Colar a lista'],
                  ['manual', 'Lançar os totais'],
                ]}
              />

              {l.modo === 'arquivo' && (
                <div className="flex flex-wrap items-center gap-s3">
                  <BotaoDeArquivo
                    aceita=".pdf,.xlsx,.xls,.htm,.html,.csv,.txt"
                    rotulo={l.arquivo ? 'Trocar o arquivo' : 'Subir a lista (PDF, Excel ou página salva)'}
                    lendo={l.lendo}
                    escolher={(f) => lerListaDoArquivo(l.id, f)}
                  />
                  {l.arquivo && <span className="text-corpo text-texto-2">{l.arquivo}</span>}
                </div>
              )}
              {l.modo === 'colar' && (
                <Field label="Cole a lista aqui (Ctrl+V)" hint="Copie do Excel ou da página do tribunal, com a linha de títulos das colunas.">
                  <Textarea rows={6} value={l.texto} onChange={(e) => atualizar(l.id, { texto: e.target.value })} />
                </Field>
              )}
              {l.modo === 'manual' && (
                <div className="space-y-s3">
                  <p className="text-corpo text-texto-2">
                    Para painéis que não deixam baixar. Lance o total de cada orçamento que aparece no painel (com o precatório consultado dentro).
                  </p>
                  {l.linhas.map((x, j) => (
                    <div key={j} className="flex flex-wrap items-end gap-s3">
                      <Field label={j === 0 ? 'Orçamento (ano)' : undefined} className="w-[140px]">
                        <Input
                          value={x.loa}
                          inputMode="numeric"
                          placeholder="2027"
                          onChange={(e) => atualizar(l.id, { linhas: l.linhas.map((y, i) => (i === j ? { ...y, loa: e.target.value } : y)) })}
                        />
                      </Field>
                      <Field label={j === 0 ? 'Valor total na lista (R$)' : undefined} className="min-w-[200px] flex-1">
                        <Input
                          value={x.valor}
                          inputMode="decimal"
                          placeholder="153.261.246,04"
                          onChange={(e) => atualizar(l.id, { linhas: l.linhas.map((y, i) => (i === j ? { ...y, valor: e.target.value } : y)) })}
                        />
                      </Field>
                      {l.linhas.length > 1 && (
                        <Button
                          variant="ghost"
                          size="sm"
                          icon={<Trash2 className="h-[14px] w-[14px]" />}
                          onClick={() => atualizar(l.id, { linhas: l.linhas.filter((_, i) => i !== j) })}
                        >
                          Tirar
                        </Button>
                      )}
                    </div>
                  ))}
                  <Button
                    variant="secondary"
                    size="sm"
                    icon={<Plus className="h-[14px] w-[14px]" />}
                    onClick={() => atualizar(l.id, { linhas: [...l.linhas, { loa: '', valor: '' }] })}
                  >
                    Mais um orçamento
                  </Button>
                  {consulta === 'precatorio' && (
                    <div className="space-y-s3 rounded-campo bg-superficie-2 p-s3">
                      <label className="flex items-center gap-s2 text-corpo text-texto">
                        <input
                          type="checkbox"
                          className="h-[16px] w-[16px] accent-marca"
                          checked={l.alvoNaLista}
                          onChange={(e) => atualizar(l.id, { alvoNaLista: e.target.checked })}
                        />
                        O precatório consultado está nesta lista
                      </label>
                      {l.alvoNaLista && (
                        <div className="grid gap-s3 md:grid-cols-3">
                          <Field label="Orçamento dele (ano)">
                            <Input value={l.alvoLoa} inputMode="numeric" placeholder="2028" onChange={(e) => atualizar(l.id, { alvoLoa: e.target.value })} />
                          </Field>
                          <Field label="Valor dele na lista (R$)">
                            <Input value={l.alvoValor} inputMode="decimal" placeholder="109.222,66" onChange={(e) => atualizar(l.id, { alvoValor: e.target.value })} />
                          </Field>
                          <Field label="Posição dele no orçamento" hint="Ex.: 212 (o 212º do orçamento).">
                            <Input value={l.alvoPosicao} inputMode="numeric" placeholder="212" onChange={(e) => atualizar(l.id, { alvoPosicao: e.target.value })} />
                          </Field>
                          <Field label="Quantos precatórios o orçamento tem">
                            <Input value={l.alvoQuantidade} inputMode="numeric" placeholder="317" onChange={(e) => atualizar(l.id, { alvoQuantidade: e.target.value })} />
                          </Field>
                          <Field label="Valor à frente dele no orçamento (R$)" hint="Opcional. Sem ele, o Radar estima pela posição." className="md:col-span-2">
                            <Input value={l.alvoAFrente} inputMode="decimal" placeholder="51.601.822,98" onChange={(e) => atualizar(l.id, { alvoAFrente: e.target.value })} />
                          </Field>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {l.erro && <Aviso tom="perigo">{l.erro}</Aviso>}
              {avisos.map((a) => (
                <Aviso key={a}>{a}</Aviso>
              ))}
              {fila.itens.length > 0 && (
                <div className="space-y-s2">
                  <div className="text-corpo text-texto">
                    <b>{l.modo === 'manual' ? 'Lançado' : 'Lido'}:</b>{' '}
                    {l.modo === 'manual'
                      ? `${porLoa.length} ${porLoa.length === 1 ? 'orçamento' : 'orçamentos'}`
                      : `${fila.itens.length} ${fila.itens.length === 1 ? 'linha' : 'linhas'}`}
                    , total {reais(somaDe(fila))}
                  </div>
                  <div className="flex flex-wrap gap-s2">
                    {porLoa.map((r) => (
                      <Badge key={r.loa} tone="gray">
                        {r.loa}: {l.modo === 'manual' ? '' : `${r.quantidade} · `}
                        {reaisCurto(r.valor)}
                      </Badge>
                    ))}
                  </div>
                  {colunas.length > 0 && <div className="text-xs text-texto-3">Colunas usadas: {colunas.join(' · ')}</div>}
                </div>
              )}
            </div>
          )
        })}
        <Button variant="secondary" icon={<Plus className="h-[16px] w-[16px]" />} onClick={() => setListas((ls) => [...ls, novaLista()])}>
          Adicionar a lista de outro tribunal (TRT, TRF)
        </Button>
      </Passo>

      {/* 3. Ajustes */}
      <Passo numero={3} titulo="Ajustes" descricao="Opcionais. Em branco, o Radar usa o padrão.">
        <div className="grid gap-s4 md:grid-cols-3">
          <Field label="Data das listas" hint="O dia em que as listas foram baixadas.">
            <Input type="date" value={dataReferencia} onChange={(e) => setDataReferencia(e.target.value)} />
          </Field>
          <Field
            label="Mês em que o ente começa a pagar"
            hint={
              publicos && calendario.some((a) => a.total > 0)
                ? 'Preenchido pelo histórico de pagamentos do SICONFI (passo 1).'
                : 'Na dúvida, janeiro: o cenário conservador já soma 3 meses. O Estado do Pará começa em junho.'
            }
          >
            <Select
              value={mesInicio}
              onChange={(e) => {
                setMesInicio(Number(e.target.value))
                setMesInformado(true)
              }}
            >
              {MESES.map((m, k) => (
                <option key={m} value={k + 1}>
                  {m}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Quanto o ente paga por ano (R$)" hint="Se souber. Em branco: paga o que vence em cada ano, até o teto da EC 136.">
            <Input value={pagamentoTexto} onChange={(e) => setPagamentoTexto(e.target.value)} inputMode="decimal" placeholder="em branco" />
          </Field>
          <Field
            label="Superpreferências no teste de estresse (%)"
            hint={
              analise.medida
                ? `Em branco: ${porcento(analise.medida.fracao * 100, 0)}, a parte das superpreferências no orçamento anterior da lista.`
                : 'Em branco: 30% do valor atrás do precatório passa à frente.'
            }
          >
            <Input value={superTexto} onChange={(e) => setSuperTexto(e.target.value)} inputMode="decimal" placeholder="em branco" />
          </Field>
          <Field
            label="Contexto do ente (vai para a nota técnica)"
            hint="Regime geral ou especial, decisões do tribunal, artigos da LDO, nota CAPAG, notícias. Deixe uma linha em branco entre parágrafos."
            className="md:col-span-2"
          >
            <Textarea rows={3} value={contexto} onChange={(e) => setContexto(e.target.value)} />
          </Field>
        </div>
      </Passo>

      {/* 4. Resposta */}
      <Passo numero={4} titulo="Resposta">
        {!resultado && <p className="text-corpo text-texto-2">Suba ao menos a lista do tribunal para ver a resposta.</p>}
        {resultado && !rcl && <Aviso>Sem a RCL, o Radar não aplica o teto da EC 136: considera que o ente paga tudo o que vence em cada ano.</Aviso>}
        {resultado && consulta === 'precatorio' && !numero.trim() && <p className="text-corpo text-texto-2">Digite o número do precatório no passo 1.</p>}
        {resultado && consulta === 'precatorio' && numero.trim() && !resultado.precatorio && (
          <Aviso>Não achei o número {numero.trim()} nas listas. Confira o número, ou o tribunal da lista.</Aviso>
        )}
        {resultado && consulta === 'loa' && !resultado.loa && <p className="text-corpo text-texto-2">Digite um ano de orçamento que exista nas listas.</p>}

        {resultado?.precatorio && (() => {
          const pr = resultado.precatorio
          const varias = pr.partes.length > 1
          return (
            <div className="space-y-s4">
              {resultado.grupos > 1 && <Aviso>Achei {resultado.grupos} precatórios com esse começo de número; mostro o primeiro. Digite o número completo.</Aviso>}
              <p className="text-corpo text-texto">
                Precatório <b>{pr.item.numero}</b> ({pr.fila.tribunal}, orçamento de {pr.loa ?? '—'}). {varias ? 'O ente termina de pagá-lo em:' : 'O dinheiro do ente chega a ele em:'}
              </p>
              <div className="grid gap-s3 md:grid-cols-2">
                <Data rotulo="Cenário-base" d={pr.quitacao.base} loa={pr.loa} />
                <Data rotulo="Cenário conservador (25% menos, 3 meses depois)" d={pr.quitacao.conservador} loa={pr.loa} />
              </div>
              {varias && (
                <p className="text-corpo text-texto-2">
                  O precatório tem {pr.partes.length} partes na lista. A primeira é paga em {mesAno(pr.primeiro.base)} (base) ou {mesAno(pr.primeiro.conservador)} (conservador).
                </p>
              )}
              {(analise.estresse || analise.ritmo) && (
                <div className="grid gap-s3 md:grid-cols-2">
                  {analise.estresse && (
                    <Data
                      rotulo={`Teste de estresse: ${porcento(analise.estresse.fracao * 100, 0)} de superpreferências passam à frente (ritmo-base: ${mesAno(analise.estresse.base)}); pior caso`}
                      d={analise.estresse.conservador}
                      loa={pr.loa}
                    />
                  )}
                  {analise.ritmo && (
                    <div className="rounded-campo border border-borda bg-superficie-2 px-s4 py-s3">
                      <div className="text-xs text-texto-3">Pelo histórico de pagamentos do ente (SICONFI), o necessário é alcançado em</div>
                      <ul className="mt-s1 space-y-s1 text-corpo text-texto">
                        {analise.ritmo.linhas.map((l) => (
                          <li key={l.ano}>
                            <b>{l.base ? MESES[l.base - 1].toLowerCase() : 'não alcança no ano'}</b> no ritmo de {l.ano}
                            {l.completo ? '' : ' (parcial)'}
                            {analise.ritmo?.necessarioEstresse !== null && (
                              <span className="text-texto-2"> · estresse: {l.estresse ? MESES[l.estresse - 1].toLowerCase() : 'não alcança'}</span>
                            )}
                          </li>
                        ))}
                      </ul>
                      {analise.ritmo.margemBase !== null && (
                        <div className="mt-s1 text-xs text-texto-3">
                          O necessário é {porcento(analise.ritmo.margemBase, 0)} do menor ano completo de pagamentos.
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
              <div className="grid gap-s3 sm:grid-cols-2 md:grid-cols-4">
                <Dado rotulo="Valor na lista" valor={reais(pr.valorTotal)} />
                <Dado rotulo="Apresentação" valor={data(pr.item.apresentacao)} />
                <Dado rotulo="Posição no orçamento" valor={pr.posicaoNaLoa ? `${pr.posicaoNaLoa}ª${pr.totalNaLoa ? ` de ${pr.totalNaLoa}` : ''}` : '—'} />
                <Dado rotulo={`À frente dele no orçamento de ${pr.loa ?? '—'}`} valor={reais(pr.aFrenteNaLoa)} />
              </div>
            </div>
          )
        })()}

        {resultado?.loa && (() => {
          const l = resultado.loa
          return (
            <div className="space-y-s4">
              <p className="text-corpo text-texto">
                Orçamento de <b>{l.loa}</b>: {reais(l.valor)} nas listas ({l.porTribunal.map((t) => `${t.tribunal} ${reaisCurto(t.valor)}`).join(' · ')}).
                Prazo: 31/12/{l.loa}.
              </p>
              <div className="grid gap-s3 md:grid-cols-2">
                <Data rotulo={`Últimos pagos — cenário-base (primeiros em ${mesAno(l.primeiros.base)})`} d={l.ultimos.base} loa={l.loa} />
                <Data rotulo={`Últimos pagos — conservador (primeiros em ${mesAno(l.primeiros.conservador)})`} d={l.ultimos.conservador} loa={l.loa} />
              </div>
            </div>
          )
        })()}

        {resultado && (
          <div className="space-y-s2 border-t border-borda pt-s4">
            <div className="text-corpo font-semibold text-texto">Situação do ente</div>
            <ul className="space-y-s1 text-corpo text-texto-2">
              {resultado.diagnosticos.map((d) => (
                <li key={d.tribunal} className="flex flex-wrap items-center gap-s2">
                  <span className="font-medium text-texto">{d.tribunal}:</span>
                  {d.loaEmPagamento === null ? (
                    'sem orçamento informado'
                  ) : (
                    <>
                      fila começa no orçamento de {d.loaEmPagamento}
                      <Badge tone={d.emDia ? 'green' : d.anosDeAtraso <= 1 ? 'yellow' : 'red'}>
                        {d.emDia ? 'em dia' : `${d.anosDeAtraso} ${d.anosDeAtraso === 1 ? 'ano' : 'anos'} de atraso`}
                      </Badge>
                    </>
                  )}
                  <span>· {reaisCurto(d.total)} na fila</span>
                </li>
              ))}
              {resultado.enq.teto !== null && (
                <li>
                  <span className="font-medium text-texto">Teto da EC 136:</span> {porcento(resultado.enq.aliquota)} da RCL = {reaisCurto(resultado.enq.teto)} por ano (mora de{' '}
                  {reaisCurto(resultado.enq.mora)}, {porcento(resultado.enq.razao, resultado.enq.razao !== null && resultado.enq.razao > 0 && resultado.enq.razao < 0.01 ? 4 : 2)} da RCL).
                </li>
              )}
            </ul>
            <p className="text-xs text-texto-3">
              As datas são do depósito pelo ente. O credor recebe pelo tribunal, em geral de 1 a 3 meses depois.
            </p>
          </div>
        )}
      </Passo>

      {/* 5. O que falta */}
      {resultado && pendencias.length > 0 && (
        <Passo
          numero={5}
          titulo="O que falta para uma análise mais certeira"
          descricao="A data é uma estimativa. Estes dados deixam a resposta mais técnica; marque o que já fez."
        >
          <PainelDePendencias pendencias={pendencias} />
        </Passo>
      )}

      {/* 6. Defesa técnica */}
      {defesa && (
        <Passo numero={6} titulo="Defesa técnica" descricao="Montada com os números acima. Copie ou baixe em Word para mandar.">
          <div className="flex flex-wrap gap-s2">
            <Button variant="secondary" icon={<ClipboardCopy className="h-[16px] w-[16px]" />} onClick={copiarDefesa}>
              Copiar o texto
            </Button>
            <Button variant="secondary" icon={<Download className="h-[16px] w-[16px]" />} onClick={baixarWord}>
              Baixar em Word
            </Button>
          </div>
          {mensagem && <p className="text-xs text-texto-2">{mensagem}</p>}
          <div className="space-y-s4 rounded-cartao border border-borda p-s4">
            <h3 className="font-display text-lg font-semibold text-texto">{defesa.titulo}</h3>
            {defesa.secoes.map((s) => (
              <SecaoDaDefesa key={s.titulo} s={s} />
            ))}
          </div>
        </Passo>
      )}
    </div>
  )
}
