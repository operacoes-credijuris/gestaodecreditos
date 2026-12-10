// _shared/emailDaTarefa.ts
// O E-MAIL DA TAREFA (07/12/2026): o pedido à serventia ou ao gabinete, redigido
// pelo Opus 5.5 a partir da tarefa, das movimentações e do cadastro do crédito.
//
// Puro: sem Deno, sem SDK, sem rede. A Edge Function email-tarefa e os testes
// (src/lib/__tests__/emailDaTarefa.test.ts) importam daqui.
//
// O QUE FICA AQUI, E NÃO COM O MODELO:
//   - O DESTINATÁRIO. O modelo diz se o pedido é da serventia ou do gabinete; o
//     endereço sai da aba Contatos, por código. Endereço de e-mail é coisa que
//     modelo nenhum pode inventar.
//   - A ASSINATURA. É a de Configurações, colada por código no fim do corpo,
//     sempre igual — o modelo escreve até o fecho ("Atenciosamente,").

export type Destino = 'serventia' | 'gabinete'

export const ROTULO_DO_DESTINO: Record<Destino, string> = {
  serventia: 'Serventia (secretaria / cartório)',
  gabinete: 'Gabinete do juiz',
}

// ---------------------------------------------------------------------------
// O ÓRGÃO E O CONTATO

/** O identificador do órgão julgador na aba Contatos: "comarca / vara". */
export function orgaoDoJuizo(comarca?: string | null, vara?: string | null): string {
  const c = (comarca ?? '').trim()
  const v = (vara ?? '').trim()
  if (c && v) return `${c} / ${v}`
  return c || v
}

/** O órgão como se escreve: "11ª Vara Federal de Belo Horizonte". */
export function rotuloDoJuizo(comarca?: string | null, vara?: string | null): string {
  const c = (comarca ?? '').trim()
  const v = (vara ?? '').trim()
  if (c && v) return `${v} de ${c}`
  return c || v
}

/**
 * A chave de comparação de dois nomes de órgão: sem acento, sem caixa, sem
 * pontuação e com "ª"/"º" como letra. "Belo Horizonte / 11ª Vara Federal" e
 * "belo horizonte/11a vara federal" são o mesmo órgão — digitados por pessoas
 * diferentes, em telas diferentes.
 */
export function chaveDoOrgao(s: string | null | undefined): string {
  return String(s ?? '')
    .replace(/ª/g, 'a')
    .replace(/º|°/g, 'o')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9/]+/g, ' ')
    .replace(/\s*\/\s*/g, '/')
    .trim()
}

export interface ContatoDoOrgao {
  orgao: string | null
  tipo?: string | null
  serventia_email: string | null
  gabinete_email: string | null
}

/**
 * O contato do órgão julgador, na aba Contatos. Primeiro o nome exato (é o que a
 * própria aba grava, a partir da comarca e da vara do crédito); depois o nome
 * normalizado. Contato de órgão AUXILIAR (contadoria, central de precatórios…)
 * nunca casa: não é o juízo do processo.
 */
export function acharContato<T extends ContatoDoOrgao>(
  contatos: readonly T[],
  comarca?: string | null,
  vara?: string | null,
): T | null {
  const orgao = orgaoDoJuizo(comarca, vara)
  if (!orgao) return null
  const julgadores = contatos.filter((c) => c.tipo !== 'auxiliar' && c.orgao)
  const exato = julgadores.find((c) => (c.orgao ?? '').trim() === orgao)
  if (exato) return exato
  const chave = chaveDoOrgao(orgao)
  return julgadores.find((c) => chaveDoOrgao(c.orgao) === chave) ?? null
}

/** Um endereço de e-mail plausível (sem espaço, com @ e domínio com ponto). */
export function emailValido(s: string): boolean {
  return /^[^\s@,;<>()]+@[^\s@,;<>()]+\.[^\s@,;<>()]+$/.test(s.trim())
}

/** Os endereços de um campo "Para" (separados por vírgula, ponto e vírgula ou espaço). */
export function enderecosDoCampo(campo: string | null | undefined): string[] {
  return String(campo ?? '')
    .split(/[,;\s]+/)
    .map((s) => s.trim())
    .filter(Boolean)
}

export interface EscolhaDoEmail {
  /** O endereço escolhido; vazio se o órgão não tem nenhum cadastrado. */
  para: string
  /** De onde o endereço saiu — pode não ser o destino pedido (ver `trocado`). */
  destino: Destino
  /** O destino pedido não tinha e-mail, e foi usado o do outro. */
  trocado: boolean
}

/**
 * O e-mail do destino pedido; se ele não tem, o do outro (com aviso) — melhor
 * mandar à serventia um pedido de despacho do que não mandar, e a pessoa vê a
 * troca antes de enviar.
 */
export function escolherEmail(contato: ContatoDoOrgao | null, destino: Destino): EscolhaDoEmail {
  const de = (d: Destino) => (d === 'serventia' ? contato?.serventia_email : contato?.gabinete_email)?.trim() ?? ''
  const pedido = de(destino)
  if (pedido) return { para: pedido, destino, trocado: false }
  const outro: Destino = destino === 'serventia' ? 'gabinete' : 'serventia'
  const alternativo = de(outro)
  if (alternativo) return { para: alternativo, destino: outro, trocado: true }
  return { para: '', destino, trocado: false }
}

// ---------------------------------------------------------------------------
// O DOSSIÊ

export interface CreditoDoEmail {
  numero_cnj: string | null
  tribunal: string | null
  comarca: string | null
  vara: string | null
  cedente: string | null
  cessionario: string | null
  entidade_devedora: string | null
  tipo_credito?: string[] | null
  especie_requisitorio?: string | null
  data_aquisicao?: string | null
  status?: string | null
}

export interface TarefaDoEmail {
  tipo: string | null
  notes: string | null
  processo: string | null
  start_date?: string | null
  date_deadline?: string | null
}

export interface AndamentoDoEmail {
  data: string | null
  conteudo: string | null
}

/** Quantos andamentos vão ao modelo: os mais recentes dizem onde o processo está. */
export const MAX_ANDAMENTOS_DO_EMAIL = 40

/**
 * O que o modelo lê. ORDEM CRONOLÓGICA CRESCENTE (a lição da carteira-resumo e
 * da petição: entregar do mais novo para o mais velho desfaz a causalidade), e
 * o último andamento repetido no fim, marcado.
 *
 * `andamentos` chega do mais RECENTE para o mais antigo — é assim que se pegam
 * os N últimos.
 */
export function montarDossieDoEmail(args: {
  tarefa: TarefaDoEmail
  credito: CreditoDoEmail | null
  apenso?: { numero: string | null } | null
  andamentos: readonly AndamentoDoEmail[]
  totalAndamentos: number
  hoje: string
}): string {
  const { tarefa, credito, apenso, andamentos, totalAndamentos, hoje } = args
  const l: string[] = []
  l.push(`Hoje é ${hoje}.`)
  l.push('')
  l.push('## A tarefa (o que a equipe precisa resolver)')
  l.push(`- Tipo: ${tarefa.tipo?.trim() || 'não informado'}`)
  l.push(`- Descrição: ${tarefa.notes?.trim() || 'sem descrição'}`)
  if (tarefa.start_date) l.push(`- Início: ${tarefa.start_date}`)
  if (tarefa.date_deadline) l.push(`- Prazo: ${tarefa.date_deadline}`)

  l.push('')
  l.push('## O processo')
  const numero = credito?.numero_cnj?.trim() || tarefa.processo?.trim() || ''
  l.push(`- Número: ${numero || 'não informado'}`)
  if (credito) {
    const juizo = rotuloDoJuizo(credito.comarca, credito.vara)
    l.push(`- Órgão julgador: ${juizo || 'não informado'}`)
    l.push(`- Tribunal: ${credito.tribunal?.trim() || 'não informado'}`)
    if (apenso?.numero) {
      l.push(
        '- ATENÇÃO: estes são autos APENSOS/vinculados a um crédito cujo processo principal tem outro número; ' +
          'o e-mail é sobre ESTES autos.',
      )
    }
    l.push(`- Credor original / exequente (cedente): ${credito.cedente?.trim() || 'não informado'}`)
    l.push(`- Cessionário do crédito (cliente da Credijuris): ${credito.cessionario?.trim() || 'não informado'}`)
    l.push(`- Ente devedor / executado: ${credito.entidade_devedora?.trim() || 'não informado'}`)
    const tipo = (credito.tipo_credito ?? []).filter(Boolean).join(', ')
    if (tipo) l.push(`- Natureza do crédito: ${tipo}`)
    if (credito.especie_requisitorio) l.push(`- Requisitório: ${credito.especie_requisitorio}`)
    if (credito.data_aquisicao) l.push(`- Data da cessão: ${credito.data_aquisicao}`)
  } else {
    l.push(
      '- Este processo NÃO está cadastrado na aba Créditos: órgão julgador e partes só se souberem pelos ' +
        'andamentos abaixo. O que não estiver lá vai como lacuna [entre colchetes] para a equipe preencher.',
    )
  }

  const cronologico = [...andamentos].reverse()
  l.push('')
  l.push(
    `## Andamentos do processo (${andamentos.length} de ${totalAndamentos}, do mais ANTIGO para o mais RECENTE)`,
  )
  if (cronologico.length === 0) {
    l.push('Nenhum andamento sincronizado do ADVBOX para este processo.')
  } else {
    for (const m of cronologico) l.push(`- ${m.data ?? 'sem data'}: ${(m.conteudo ?? '').trim()}`)
    const ultimo = cronologico[cronologico.length - 1]
    l.push('')
    l.push(`>>> ANDAMENTO MAIS RECENTE (${ultimo.data ?? 'sem data'}): ${(ultimo.conteudo ?? '').trim()}`)
  }
  return l.join('\n')
}

// ---------------------------------------------------------------------------
// O PEDIDO AO MODELO

/** O formato da resposta (saída estruturada do Opus 5.5). */
export const ESQUEMA_DO_EMAIL = {
  type: 'object',
  properties: {
    destino: { type: 'string', enum: ['serventia', 'gabinete'] },
    motivo_destino: { type: 'string' },
    assunto: { type: 'string' },
    corpo: { type: 'string' },
    resposta: { type: 'string' },
  },
  required: ['destino', 'motivo_destino', 'assunto', 'corpo', 'resposta'],
  additionalProperties: false,
} as const

export const SISTEMA_DO_EMAIL = `Você redige, para o setor jurídico da Credijuris, e-mails a órgãos do Poder Judiciário brasileiro — à SERVENTIA (secretaria/cartório da vara) ou ao GABINETE do juiz — a partir de uma tarefa interna, dos andamentos do processo e do cadastro do crédito.

A Credijuris compra créditos judiciais (precatórios e RPVs) de quem os tem a receber contra o poder público. O cedente é o credor original (em regra o exequente); o cessionário é quem adquiriu o crédito; o ente devedor é o executado. Os e-mails pedem ao juízo providências de andamento: expedição ou retificação de ofício requisitório, juntada ou apreciação de petição, registro da cessão, expedição de alvará, certidão, informação sobre o estado dos autos, cumprimento de despacho, remessa à contadoria, e similares.

COMO DECIDIR O DESTINO
- "serventia": atos de expediente e cartório — juntada, certidão, expedição de ofício/alvará já determinado, cumprimento de despacho, informação processual, cadastro de advogado ou cessionário, remessa, intimação. É o destino da maioria dos pedidos.
- "gabinete": o que depende do juiz — autos conclusos aguardando decisão ou despacho há tempo, apreciação de pedido pendente (inclusive urgente), reconsideração.
- Se a descrição da tarefa disser expressamente a quem enviar, siga-a.
- Em "motivo_destino", uma frase curta dizendo por quê.

COMO ESCREVER
- Tom sempre cordial, respeitoso e institucional, como uma solicitação de advogado a órgão judiciário. Português formal, sem jargão desnecessário, sem bajulação, sem ameaça.
- Vocativo conforme o destino: à serventia, "Prezados(as) servidores(as) da [órgão]," ou "Prezado(a) Senhor(a) Diretor(a) de Secretaria,"; ao gabinete, "Excelentíssimo(a) Senhor(a) Juiz(a)," ou "Prezada equipe do Gabinete da [órgão],".
- O corpo SEMPRE identifica, logo no início: o número do processo, o órgão julgador e as partes (exequente/credor, executado/ente devedor e, quando houver cessão registrada nos autos ou pedido sobre ela, o cessionário). Pode ser em linhas próprias ("Processo nº …", "Exequente: …", "Executado: …").
- Contextualize de forma PROPORCIONAL: um pedido simples (uma certidão, uma informação) leva uma ou duas frases de contexto; um pedido que depende do histórico (ofício pendente há meses, decisão já proferida e não cumprida, petição sem apreciação) leva o histórico essencial, com as DATAS dos andamentos que o justificam.
- Diga com clareza o que se pede, e por quê — os dados que justificam o pedido (datas, decisões, petições, valores quando constarem dos andamentos).
- Termine com um agradecimento breve e o fecho "Atenciosamente," NA ÚLTIMA LINHA. NÃO escreva nome, OAB nem assinatura: a plataforma acrescenta a assinatura configurada logo abaixo do fecho.
- Texto simples, com parágrafos separados por uma linha em branco. Não use marcações por conta própria (sem #, sem listas com hífen salvo quando muito úteis). O usuário pode marcar **negrito** (dois asteriscos) e *itálico* (um asterisco): quando o rascunho dele tiver essas marcas, PRESERVE-AS nos mesmos trechos, e use-as se ele pedir para destacar algo.
- NUNCA invente fato, data, número, nome, valor ou decisão. O que faltar e for necessário vai como lacuna entre colchetes, ex.: [data da petição]. Nunca contrarie o andamento mais recente.
- O assunto é curto e informativo, e começa pelo número do processo. Ex.: "Processo nº 0001234-56.2019.8.13.0024 — Solicitação de expedição de ofício requisitório".

A CONVERSA
- No primeiro pedido, redija o e-mail. Depois, o usuário pode pedir ajustes, dar contexto novo ou corrigir fatos: incorpore e devolva SEMPRE o e-mail inteiro atualizado (assunto e corpo completos), não só o trecho alterado.
- Se o usuário editou o rascunho à mão, parta da versão dele.
- Em "resposta", fale com o usuário em uma ou duas frases: o que você fez ou mudou, e qualquer lacuna que ele precise preencher ou ponto que mereça conferência. Sem repetir o e-mail.`

/** O que o modelo devolve, já conferido. */
export interface EmailRedigido {
  destino: Destino
  motivo_destino: string
  assunto: string
  corpo: string
  resposta: string
}

/** Confere e limpa a saída do modelo; null se não é um e-mail utilizável. */
export function lerEmailRedigido(valor: unknown): EmailRedigido | null {
  if (!valor || typeof valor !== 'object') return null
  const v = valor as Record<string, unknown>
  const texto = (x: unknown) => (typeof x === 'string' ? x.trim() : '')
  const assunto = texto(v.assunto).replace(/\s+/g, ' ')
  const corpo = texto(v.corpo)
  if (!assunto || !corpo) return null
  return {
    destino: v.destino === 'gabinete' ? 'gabinete' : 'serventia',
    motivo_destino: texto(v.motivo_destino),
    assunto,
    corpo,
    resposta: texto(v.resposta),
  }
}

// ---------------------------------------------------------------------------
// A ASSINATURA

/** A assinatura de quando ninguém configurou outra. */
export const ASSINATURA_PADRAO = 'Advogado - OAB/[UF] n° ______'

/**
 * O corpo SEM a assinatura configurada no fim (para devolver ao modelo o
 * rascunho que a pessoa vê, que já a tem).
 */
export function semAssinatura(corpo: string, assinatura: string): string {
  const c = corpo.replace(/\s+$/, '')
  const a = assinatura.trim()
  if (a && c.endsWith(a)) return c.slice(0, c.length - a.length).replace(/\s+$/, '')
  return c
}

/**
 * O corpo com a assinatura configurada no fim, uma vez só — mesmo que o modelo
 * a tenha escrito, contra a regra.
 */
export function comAssinatura(corpo: string, assinatura: string): string {
  const base = semAssinatura(corpo, assinatura)
  const a = assinatura.trim()
  return a ? `${base}\n\n${a}` : base
}

// ---------------------------------------------------------------------------
// A CONVERSA

/** Um turno da conversa, como a tela guarda. */
export interface TurnoDaConversa {
  papel: 'usuario' | 'ia'
  texto: string
  /** Nos turnos da IA: o e-mail que ela devolveu naquele turno. */
  rascunho?: { destino: Destino; assunto: string; corpo: string } | null
}

export interface MensagemDoPedido {
  role: 'user' | 'assistant'
  content: string
}

/** Turnos guardados no máximo — além disso, os do meio saem (o primeiro pedido fica). */
export const MAX_TURNOS = 24

/**
 * As mensagens do pedido ao modelo: o dossiê como primeiro turno do usuário, e a
 * conversa da tela depois. Os turnos da IA voltam como o JSON que ela devolveu
 * (é o formato que ela mesma produz). Sem conversa, é o pedido da primeira
 * redação.
 *
 * `atual` é o rascunho como está NA TELA: se difere do último que a IA
 * devolveu, a pessoa o editou, e o último pedido leva a versão dela.
 */
export function mensagensDoPedido(args: {
  dossie: string
  conversa: readonly TurnoDaConversa[]
  atual?: { assunto: string; corpo: string } | null
  assinatura: string
}): MensagemDoPedido[] {
  const { dossie, assinatura } = args
  const conversa = args.conversa
    .filter((t) => t && (t.papel === 'ia' ? !!t.rascunho : t.papel === 'usuario' && String(t.texto ?? '').trim() !== ''))
    .slice(-MAX_TURNOS)

  const msgs: MensagemDoPedido[] = [
    { role: 'user', content: `${dossie}\n\nRedija o e-mail desta tarefa.` },
  ]
  let ultimoRascunho: { assunto: string; corpo: string } | null = null
  for (const t of conversa) {
    if (t.papel === 'ia') {
      const r = t.rascunho
      if (!r) continue
      // Duas mensagens seguidas do mesmo papel a API recusa: um turno da IA sem
      // pedido antes dele (o primeiro, que respondeu ao dossiê) entra direto.
      if (msgs[msgs.length - 1].role === 'assistant') continue
      ultimoRascunho = { assunto: r.assunto, corpo: semAssinatura(r.corpo, assinatura) }
      msgs.push({
        role: 'assistant',
        content: JSON.stringify({
          destino: r.destino,
          motivo_destino: '',
          assunto: r.assunto,
          corpo: ultimoRascunho.corpo,
          resposta: t.texto,
        }),
      })
    } else {
      const texto = t.texto.trim()
      if (msgs[msgs.length - 1].role === 'user') {
        msgs[msgs.length - 1] = { role: 'user', content: `${msgs[msgs.length - 1].content}\n\n${texto}` }
      } else {
        msgs.push({ role: 'user', content: texto })
      }
    }
  }

  // A conversa termina num turno da IA (o caso do "regerar" com a conversa
  // inteira): pede-se outra versão.
  if (msgs[msgs.length - 1].role === 'assistant') {
    msgs.push({ role: 'user', content: 'Escreva outra versão do e-mail, com o mesmo conteúdo e outra redação.' })
  }

  const atual = args.atual
  if (atual && ultimoRascunho) {
    const corpoAtual = semAssinatura(atual.corpo ?? '', assinatura)
    const editado = atual.assunto.trim() !== ultimoRascunho.assunto.trim() || corpoAtual.trim() !== ultimoRascunho.corpo.trim()
    if (editado) {
      const ultima = msgs[msgs.length - 1]
      msgs[msgs.length - 1] = {
        role: 'user',
        content:
          `(Editei o rascunho à mão. Esta é a versão atual — parta dela.)\nAssunto: ${atual.assunto.trim()}\n\n${corpoAtual}\n\n` +
          ultima.content,
      }
    }
  }
  return msgs
}

// ---------------------------------------------------------------------------
// O QUE FALTA ANTES DE ENVIAR

/** As lacunas [entre colchetes] que ficaram no texto. */
export function lacunasDoTexto(texto: string): string[] {
  const achadas = texto.match(/\[[^\]\n]{1,80}\]/g) ?? []
  return [...new Set(achadas)]
}

/**
 * O que impede o envio (erros) e o que merece conferência (avisos). A tela
 * mostra os dois; o servidor recusa só os erros.
 */
export function conferirEnvio(args: {
  para: string
  /** Com cópia (Cc) e com cópia oculta (Cco), opcionais. */
  cc?: string
  cco?: string
  assunto: string
  corpo: string
  /** A assinatura configurada: conferida à parte, e fora da busca de lacunas. */
  assinatura?: string
}): { erros: string[]; avisos: string[] } {
  const erros: string[] = []
  const avisos: string[] = []
  const enderecos = enderecosDoCampo(args.para)
  if (enderecos.length === 0) erros.push('Informe o destinatário.')
  const invalidos = enderecos.filter((e) => !emailValido(e))
  if (invalidos.length) erros.push(`E-mail inválido: ${invalidos.join(', ')}.`)
  if (enderecos.length > 5) erros.push('No máximo 5 destinatários.')
  for (const [rotulo, campo] of [['Cc', args.cc], ['Cco', args.cco]] as const) {
    const lista = enderecosDoCampo(campo)
    const ruins = lista.filter((e) => !emailValido(e))
    if (ruins.length) erros.push(`E-mail inválido em ${rotulo}: ${ruins.join(', ')}.`)
    if (lista.length > 10) erros.push(`No máximo 10 endereços em ${rotulo}.`)
  }
  if (!args.assunto.trim()) erros.push('O assunto está vazio.')
  if (!args.corpo.trim()) erros.push('O corpo está vazio.')
  const assinatura = (args.assinatura ?? '').trim()
  const corpo = assinatura ? semAssinatura(args.corpo, assinatura) : args.corpo
  const lacunas = lacunasDoTexto(`${args.assunto}\n${corpo}`)
  if (lacunas.length) avisos.push(`Há lacunas para preencher: ${lacunas.join(', ')}.`)
  if (assinatura && args.corpo.includes(assinatura) && assinaturaIncompleta(assinatura)) {
    avisos.push('A assinatura ainda está incompleta (UF ou número da OAB) — o admin ajusta em Configurações → E-mail das tarefas.')
  }
  return { erros, avisos }
}

/** A assinatura ainda tem a UF ou o número em branco ("[UF]", "______")? */
export function assinaturaIncompleta(assinatura: string): boolean {
  return /\[[^\]]*\]|_{3,}/.test(assinatura)
}

// ---------------------------------------------------------------------------
// NEGRITO E ITÁLICO (pedido do dono, 10/12/2026)
//
// O corpo continua TEXTO na tela, com marcas leves: **negrito** e *itálico* —
// o que os botões B e I (e Ctrl+B / Ctrl+I) põem em volta da seleção. No envio
// ele vira HTML, que o Gmail do juízo mostra formatado, e vai junto a versão em
// texto puro, sem as marcas, para quem lê sem HTML. Marcas, e não um editor
// rico: o texto vai e volta da IA do jeito que ela lê e escreve, e o que a
// pessoa vê é exatamente o que fica gravado.

const AMBOS = /\*\*\*(?=\S)([\s\S]*?\S)\*\*\*/g
const NEGRITO = /\*\*(?=\S)([\s\S]*?\S)\*\*/g
const ITALICO = /(^|[^*\w])\*(?=[^\s*])([^*\n]*?[^\s*])\*(?![*\w])/g

function escaparHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/** O corpo em HTML: parágrafos, quebras de linha, negrito e itálico. */
export function htmlDoCorpo(corpo: string): string {
  const paragrafos = corpo
    .replace(/\r\n/g, '\n')
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)
  const miolo = paragrafos
    .map((p) => {
      const h = escaparHtml(p)
        .replace(AMBOS, '<strong><em>$1</em></strong>')
        .replace(NEGRITO, '<strong>$1</strong>')
        .replace(ITALICO, '$1<em>$2</em>')
        .replace(/\n/g, '<br>')
      return `<p style="margin:0 0 12px">${h}</p>`
    })
    .join('')
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#1f2328">${miolo}</div>`
}

/** O corpo em texto puro, sem as marcas de negrito e itálico. */
export function textoSemMarcas(corpo: string): string {
  return corpo.replace(AMBOS, '$1').replace(NEGRITO, '$1').replace(ITALICO, '$1$2')
}

/** O corpo tem alguma marca de negrito ou itálico? */
export function temMarcas(corpo: string): boolean {
  return textoSemMarcas(corpo) !== corpo
}

/**
 * Põe ou tira a marca em volta da seleção. Devolve o texto e a seleção novos (a
 * seleção continua sobre o mesmo trecho). Sem seleção, põe o par e o cursor no
 * meio, para digitar. Os espaços das pontas ficam fora da marca: "**texto **"
 * não é negrito.
 */
export function alternarMarca(
  texto: string,
  inicio: number,
  fim: number,
  marca: '**' | '*',
): { texto: string; inicio: number; fim: number } {
  const n = marca.length
  const antes = texto.slice(0, inicio)
  const trecho = texto.slice(inicio, fim)
  const depois = texto.slice(fim)
  // Um "*" colado num "**" é parte do negrito, não um itálico.
  const soNegritoAntes = antes.endsWith('**') && !antes.endsWith('***')
  const soNegritoDepois = depois.startsWith('**') && !depois.startsWith('***')
  const marcadoPorFora =
    antes.endsWith(marca) && depois.startsWith(marca) && (marca === '**' || (!soNegritoAntes && !soNegritoDepois))
  if (marcadoPorFora) {
    return { texto: antes.slice(0, -n) + trecho + depois.slice(n), inicio: inicio - n, fim: fim - n }
  }
  if (trecho.length > 2 * n && trecho.startsWith(marca) && trecho.endsWith(marca)) {
    const miolo = trecho.slice(n, -n)
    return { texto: antes + miolo + depois, inicio, fim: inicio + miolo.length }
  }
  const espIni = trecho.length - trecho.trimStart().length
  const espFim = trecho.length - trecho.trimEnd().length
  const miolo = trecho.trim()
  const novo = antes + trecho.slice(0, espIni) + marca + miolo + marca + trecho.slice(trecho.length - espFim) + depois
  const a = inicio + espIni + n
  return { texto: novo, inicio: a, fim: a + miolo.length }
}
