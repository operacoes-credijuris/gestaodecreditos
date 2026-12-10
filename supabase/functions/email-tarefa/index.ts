// O E-MAIL DA TAREFA (07/12/2026): redige, com o Opus 5.5, o pedido à serventia
// ou ao gabinete — e o envia pelo Gmail da casa.
//
// Três ações:
//
//   { action: 'contexto', processo_id?, apenso_id?, tarefa_id? }
//       O que a janela mostra antes de redigir: remetente, assinatura, se o
//       Gmail está configurado, o órgão e os e-mails dele na aba Contatos, e os
//       envios já feitos desta tarefa. Sem IA.
//
//   { action: 'redigir', tarefa, processo_id?, apenso_id?, conversa?, atual? }
//       Lê a tarefa, as movimentações e o cadastro do crédito, e devolve assunto,
//       corpo (com a assinatura de Configurações), destino e destinatário. Com
//       `conversa`, é o chat à parte: o pedido do usuário refina o e-mail, e a
//       resposta traz o e-mail inteiro de novo. Sem estado no servidor — a
//       conversa vive na tela e vem inteira a cada pedido.
//
//   { action: 'enviar', tarefa_id, processo_id?, numero?, para, assunto, corpo }
//       Envia pelo SMTP do Gmail (porta 465: as Edge Functions do Supabase
//       bloqueiam 25 e 587) com a senha de app gravada por salvar-senha-gmail, e
//       registra em emails_enviados.
//
// O DESTINATÁRIO NUNCA SAI DO MODELO: ele escolhe serventia ou gabinete; o
// endereço vem da aba Contatos, por código (_shared/emailDaTarefa.ts).
import Anthropic from 'npm:@anthropic-ai/sdk@0.115.0'
// @deno-types="npm:@types/nodemailer@6.4.17"
import nodemailer from 'npm:nodemailer@6.9.16'
import { corsHeaders, jsonResponse } from '../_shared/cors.ts'
import { ERRO_ACESSO, getCallerAtivo, serviceClient } from '../_shared/auth.ts'
import { chaveAnthropic } from '../_shared/segredos.ts'
import { traduzirFalhaDaAnthropic } from '../_shared/falhaDaAnthropic.ts'
import { estourouOTempo, sinalAteOTeto } from '../_shared/relogioDaInvocacao.ts'
import { OPUS_VIGENTE } from '../_shared/modeloDoAssistente.ts'
import {
  ESFORCO_PADRAO_DO_OPUS,
  lerSaidaEstruturada,
  type NoFormatoDoOpus,
} from '../_shared/respostaDoClaude.ts'
import {
  ASSINATURA_PADRAO,
  type AndamentoDoEmail,
  type ContatoDoOrgao,
  type CreditoDoEmail,
  ESQUEMA_DO_EMAIL,
  MAX_ANDAMENTOS_DO_EMAIL,
  SISTEMA_DO_EMAIL,
  type TarefaDoEmail,
  type TurnoDaConversa,
  acharContato,
  comAssinatura,
  conferirEnvio,
  htmlDoCorpo,
  textoSemMarcas,
  enderecosDoCampo,
  escolherEmail,
  lerEmailRedigido,
  mensagensDoPedido,
  montarDossieDoEmail,
  rotuloDoJuizo,
} from '../_shared/emailDaTarefa.ts'

type Svc = ReturnType<typeof serviceClient>

const onlyDigits = (v: unknown): string => String(v ?? '').replace(/\D/g, '')

interface Configuracao {
  remetente: string
  remetente_nome: string
  assinatura: string
}

async function lerConfiguracao(svc: Svc): Promise<Configuracao> {
  const { data } = await svc
    .from('configuracao_email')
    .select('remetente, remetente_nome, assinatura')
    .eq('id', 1)
    .maybeSingle()
  return {
    remetente: (data?.remetente as string | undefined)?.trim() || 'juridicocredijuris@gmail.com',
    remetente_nome: (data?.remetente_nome as string | undefined)?.trim() ?? '',
    assinatura: (data?.assinatura as string | undefined)?.trim() || ASSINATURA_PADRAO,
  }
}

async function senhaDoGmail(svc: Svc): Promise<string | null> {
  const { data } = await svc.from('integracao_gmail_secret').select('senha_app').eq('id', 1).maybeSingle()
  return (data?.senha_app as string | undefined) || null
}

/**
 * O crédito (com os autos do apenso por cima, quando a tarefa é dele) e o
 * contato do órgão julgador. Sem crédito cadastrado, os dois vêm nulos e o
 * número da tarefa é o que vale.
 */
async function colherCredito(
  svc: Svc,
  processoId?: string | null,
  apensoId?: string | null,
): Promise<{ credito: CreditoDoEmail | null; apenso: { numero: string | null } | null; contato: ContatoDoOrgao | null }> {
  if (!processoId) return { credito: null, apenso: null, contato: null }
  const { data } = await svc
    .from('processos')
    .select(
      'numero_cnj, tribunal, comarca, vara, cedente, cessionario, entidade_devedora, tipo_credito, especie_requisitorio, data_aquisicao, status',
    )
    .eq('id', processoId)
    .maybeSingle()
  let credito = data as CreditoDoEmail | null
  let apenso: { numero: string | null } | null = null
  // TAREFA DE APENSO: os autos são os dele — número e juízo próprios, sem
  // herança do principal (a mesma regra da peticao-ia). As partes seguem as do
  // crédito.
  if (credito && apensoId) {
    const { data: ap } = await svc
      .from('apensos')
      .select('numero, tribunal, comarca, vara')
      .eq('id', apensoId)
      .maybeSingle()
    if (ap?.numero) {
      apenso = { numero: ap.numero as string }
      credito = { ...credito, numero_cnj: ap.numero, tribunal: ap.tribunal, comarca: ap.comarca, vara: ap.vara }
    }
  }
  let contato: ContatoDoOrgao | null = null
  if (credito && (credito.comarca || credito.vara)) {
    const { data: contatos } = await svc
      .from('contatos_serventias')
      .select('orgao, tipo, serventia_email, gabinete_email')
      .not('orgao', 'is', null)
    contato = acharContato((contatos ?? []) as ContatoDoOrgao[], credito.comarca, credito.vara)
  }
  return { credito, apenso, contato }
}

/** O que a janela mostra do órgão: o nome e os dois e-mails. */
function resumoDoOrgao(credito: CreditoDoEmail | null, contato: ContatoDoOrgao | null) {
  return {
    rotulo: credito ? rotuloDoJuizo(credito.comarca, credito.vara) : '',
    cadastrado: !!contato,
    serventia_email: contato?.serventia_email?.trim() || '',
    gabinete_email: contato?.gabinete_email?.trim() || '',
  }
}

function hojeEmBrasilia(): string {
  return new Date().toLocaleDateString('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    day: '2-digit',
    month: 'long',
    year: 'numeric',
  })
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  const inicio = Date.now()

  try {
    const svc = serviceClient()
    const caller = await getCallerAtivo(req, svc)
    if (!caller) return jsonResponse({ error: ERRO_ACESSO }, 401)

    const body = (await req.json().catch(() => ({}))) as {
      action?: string
      tarefa_id?: string | number | null
      tarefa?: TarefaDoEmail
      processo_id?: string | null
      apenso_id?: string | null
      numero?: string | null
      conversa?: TurnoDaConversa[]
      atual?: { assunto: string; corpo: string } | null
      para?: string
      cc?: string
      cco?: string
      assunto?: string
      corpo?: string
    }

    const config = await lerConfiguracao(svc)

    // ================= CONTEXTO =================
    if (body.action === 'contexto') {
      const { credito, contato } = await colherCredito(svc, body.processo_id, body.apenso_id)
      const { data: envios } = body.tarefa_id
        ? await svc
            .from('emails_enviados')
            .select('destinatario, assunto, enviado_por, enviado_em')
            .eq('tarefa_id', String(body.tarefa_id))
            .order('enviado_em', { ascending: false })
            .limit(10)
        : { data: [] }
      return jsonResponse({
        remetente: config.remetente,
        remetente_nome: config.remetente_nome,
        assinatura: config.assinatura,
        gmail_configurado: !!(await senhaDoGmail(svc)),
        orgao: resumoDoOrgao(credito, contato),
        envios: envios ?? [],
      })
    }

    // ================= REDIGIR =================
    if (body.action === 'redigir') {
      const tarefa = body.tarefa
      if (!tarefa || (!tarefa.notes?.trim() && !tarefa.tipo?.trim())) {
        return jsonResponse({ error: 'A tarefa não tem tipo nem descrição para dizer o que pedir.' }, 400)
      }
      const apiKey = await chaveAnthropic()
      if (!apiKey) {
        return jsonResponse(
          { error: 'Chave da Anthropic não configurada. Informe em Configurações → Integração Anthropic.' },
          400,
        )
      }

      const { credito, apenso, contato } = await colherCredito(svc, body.processo_id, body.apenso_id)
      const digits = onlyDigits(credito?.numero_cnj || tarefa.processo)
      // DESEMPATE OBRIGATÓRIO dos andamentos do mesmo dia (a lição da
      // peticao-ia: o "mais recente" não pode ser sorteado).
      const { data: movData } = digits.length >= 6
        ? await svc
            .from('advbox_movimentacoes')
            .select('data, conteudo')
            .eq('numero_digits', digits)
            .order('data', { ascending: false })
            .order('data_ts', { ascending: false, nullsFirst: false })
            .order('id', { ascending: false })
        : { data: [] }
      const todos = (movData ?? []) as AndamentoDoEmail[]

      const dossie = montarDossieDoEmail({
        tarefa,
        credito,
        apenso,
        andamentos: todos.slice(0, MAX_ANDAMENTOS_DO_EMAIL),
        totalAndamentos: todos.length,
        hoje: hojeEmBrasilia(),
      })
      const messages = mensagensDoPedido({
        dossie,
        conversa: Array.isArray(body.conversa) ? body.conversa : [],
        atual: body.atual ?? null,
        assinatura: config.assinatura,
      })

      const anthropic = new Anthropic({ apiKey, maxRetries: 1 })
      let r
      try {
        r = await anthropic.beta.messages.stream({
          model: OPUS_VIGENTE,
          // O raciocínio do Opus 5.5 conta dentro deste teto: com folga, para
          // o JSON do e-mail nunca sair cortado.
          max_tokens: 16000,
          thinking: { type: 'adaptive' },
          output_config: {
            effort: ESFORCO_PADRAO_DO_OPUS,
            format: { type: 'json_schema', schema: ESQUEMA_DO_EMAIL as unknown as Record<string, unknown> },
          },
          // RECUSA POR POLÍTICA NÃO DEIXA A PESSOA SEM E-MAIL: o servidor da
          // Anthropic tenta o modelo substituto padrão.
          betas: ['server-side-fallback-2026-07-01'],
          fallbacks: 'default',
          system: [{ type: 'text', text: SISTEMA_DO_EMAIL, cache_control: { type: 'ephemeral' } }],
          messages,
        } satisfies NoFormatoDoOpus<Anthropic.Beta.Messages.MessageCreateParamsNonStreaming>, {
          signal: sinalAteOTeto(inicio, { folgaMs: 10_000 }),
        }).finalMessage()
      } catch (e) {
        if (estourouOTempo(e) || e instanceof Anthropic.APIUserAbortError) {
          return jsonResponse({ error: 'A IA não terminou o e-mail dentro do tempo do servidor (cerca de 150 s). Tente de novo.' }, 504)
        }
        return jsonResponse({ error: mensagemDeErro(e) }, 502)
      }

      const lida = lerSaidaEstruturada<unknown>(r)
      if (!lida.ok) {
        const motivo = {
          recusa: 'A IA se recusou a redigir este e-mail (filtro de segurança da Anthropic).',
          cortada: 'A resposta da IA saiu cortada por tamanho. Tente de novo.',
          vazia: 'A IA não devolveu o e-mail.',
          invalida: 'A IA não devolveu o e-mail num formato legível. Tente de novo.',
        }[lida.motivo]
        return jsonResponse({ error: motivo }, 502)
      }
      const email = lerEmailRedigido(lida.valor)
      if (!email) return jsonResponse({ error: 'A IA devolveu um e-mail sem assunto ou sem corpo. Tente de novo.' }, 502)

      const escolha = escolherEmail(contato, email.destino)
      const avisos: string[] = []
      if (!credito) {
        avisos.push('O processo desta tarefa não está cadastrado em Créditos: confira órgão, partes e destinatário.')
      } else if (!contato) {
        avisos.push(
          `O órgão (${rotuloDoJuizo(credito.comarca, credito.vara) || 'sem comarca/vara'}) não tem contato na aba Contatos: informe o destinatário.`,
        )
      } else if (escolha.trocado) {
        avisos.push(
          `O órgão não tem e-mail do ${email.destino === 'gabinete' ? 'gabinete' : 'da serventia'} cadastrado; ` +
            `o destinatário é o ${escolha.destino === 'gabinete' ? 'do gabinete' : 'da serventia'}.`,
        )
      } else if (!escolha.para) {
        avisos.push('O órgão está na aba Contatos, mas sem e-mail cadastrado: informe o destinatário.')
      }
      if (todos.length === 0) {
        avisos.push('Não há andamentos sincronizados deste processo: o e-mail foi escrito só com a tarefa e o cadastro.')
      }

      return jsonResponse({
        assunto: email.assunto,
        corpo: comAssinatura(email.corpo, config.assinatura),
        destino: email.destino,
        motivo_destino: email.motivo_destino,
        resposta: email.resposta,
        para: escolha.para,
        destino_do_email: escolha.destino,
        orgao: resumoDoOrgao(credito, contato),
        avisos,
        // Quando o servidor caiu para o modelo substituto, a tela diz.
        modelo: r.model,
      })
    }

    // ================= ENVIAR =================
    if (body.action === 'enviar') {
      const para = String(body.para ?? '')
      const assunto = String(body.assunto ?? '').replace(/\s+/g, ' ').trim()
      const corpo = String(body.corpo ?? '').replace(/\r\n/g, '\n').trim()
      const cc = String(body.cc ?? '')
      const cco = String(body.cco ?? '')
      const { erros } = conferirEnvio({ para, cc, cco, assunto, corpo })
      if (erros.length) return jsonResponse({ error: erros.join(' ') }, 400)

      const senha = await senhaDoGmail(svc)
      if (!senha) {
        return jsonResponse(
          {
            error:
              'O Gmail do remetente ainda não foi conectado. O administrador informa a senha de app em ' +
              'Configurações → E-mail das tarefas.',
          },
          400,
        )
      }

      const { data: perfil } = await svc.from('profiles').select('nome, email').eq('id', caller.id).maybeSingle()
      const quem = (perfil?.nome as string | undefined)?.trim() || (perfil?.email as string | undefined) || caller.email || ''

      const transporte = nodemailer.createTransport({
        host: 'smtp.gmail.com',
        port: 465,
        secure: true,
        auth: { user: config.remetente, pass: senha },
        connectionTimeout: 20_000,
        greetingTimeout: 20_000,
        socketTimeout: 40_000,
      })

      let messageId: string | null = null
      try {
        const info = await transporte.sendMail({
          from: config.remetente_nome ? { name: config.remetente_nome, address: config.remetente } : config.remetente,
          to: enderecosDoCampo(para),
          cc: enderecosDoCampo(cc),
          bcc: enderecosDoCampo(cco),
          subject: assunto,
          // Negrito e itálico vão no HTML; o texto puro vai junto, sem as marcas.
          text: textoSemMarcas(corpo),
          html: htmlDoCorpo(corpo),
        })
        messageId = info.messageId ?? null
      } catch (e) {
        return jsonResponse({ error: mensagemDoSmtp(e) }, 502)
      } finally {
        transporte.close()
      }

      // O REGISTRO NÃO DESFAZ O ENVIO: o e-mail já saiu. Se gravar falhar, a
      // resposta diz que foi enviado, com o aviso.
      const { error: erroDoRegistro } = await svc.from('emails_enviados').insert({
        tarefa_id: body.tarefa_id != null ? String(body.tarefa_id) : null,
        processo_id: body.processo_id || null,
        numero: body.numero ?? null,
        remetente: config.remetente,
        // Cc e Cco no mesmo campo, sem migração: é o registro de quem recebeu.
        destinatario: [
          enderecosDoCampo(para).join(', '),
          enderecosDoCampo(cc).length ? `Cc: ${enderecosDoCampo(cc).join(', ')}` : '',
          enderecosDoCampo(cco).length ? `Cco: ${enderecosDoCampo(cco).join(', ')}` : '',
        ]
          .filter(Boolean)
          .join(' · '),
        assunto,
        corpo,
        message_id: messageId,
        enviado_por: quem,
      })
      if (erroDoRegistro) console.warn('email-tarefa: envio não registrado:', erroDoRegistro.message)

      return jsonResponse({
        ok: true,
        message_id: messageId,
        aviso: erroDoRegistro ? 'O e-mail foi enviado, mas não ficou registrado no histórico da tarefa.' : null,
      })
    }

    return jsonResponse({ error: 'Ação desconhecida.' }, 400)
  } catch (e) {
    return jsonResponse({ error: String((e as Error)?.message ?? e) }, 500)
  }
})

/** A falha da Anthropic em português, com onde corrigir. */
function mensagemDeErro(err: unknown): string {
  const bruto = (err as Error)?.message ?? String(err)
  const status = (err as { status?: number })?.status
  const traduzida = traduzirFalhaDaAnthropic(bruto)
  if (traduzida !== bruto) return traduzida
  if (status === 401) return 'A Anthropic recusou a chave de API. Confira em Configurações → Integração Anthropic.'
  if (status === 429) return 'Limite de uso da Anthropic atingido. Tente de novo em instantes.'
  if (status && status >= 500) return 'A Anthropic está indisponível no momento. Tente de novo em instantes.'
  return bruto
}

/** A falha do Gmail em português — a senha recusada é a comum. */
function mensagemDoSmtp(err: unknown): string {
  const e = err as { code?: string; responseCode?: number; message?: string }
  const msg = e?.message ?? String(err)
  if (e?.code === 'EAUTH' || e?.responseCode === 535 || /535|Username and Password not accepted/i.test(msg)) {
    return (
      'O Gmail recusou o login do remetente. A senha de app pode ter sido revogada ou ser de outra conta — ' +
      'o administrador gera outra em myaccount.google.com/apppasswords e informa em Configurações → E-mail das tarefas.'
    )
  }
  if (e?.code === 'ETIMEDOUT' || e?.code === 'ECONNECTION' || /timeout/i.test(msg)) {
    return (
      'O servidor do Gmail não respondeu a tempo, e não deu para confirmar o envio. Confira a pasta Enviados ' +
      'do remetente antes de tentar de novo, para não mandar em dobro.'
    )
  }
  if (e?.code === 'EENVELOPE' || e?.responseCode === 550 || e?.responseCode === 553) {
    return `O Gmail recusou o destinatário: ${msg}`
  }
  return `O Gmail não aceitou o envio: ${msg}`
}
