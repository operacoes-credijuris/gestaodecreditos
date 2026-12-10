// O E-MAIL DA TAREFA (07/12/2026): a IA (Opus 5.5) lê a tarefa, os andamentos e
// o cadastro do crédito, redige o pedido à serventia ou ao gabinete, e a
// plataforma o envia pelo Gmail da casa.
//
// A JANELA TEM DUAS METADES:
//   - à esquerda, o e-mail — De (fixo, de Configurações), Para (da aba Contatos,
//     editável), Assunto e Corpo (editáveis, com a assinatura de Configurações);
//   - à direita, a CONVERSA com a IA: "mencione a petição de 10/11", "mais
//     curto", "mande ao gabinete". Cada pedido devolve o e-mail inteiro de novo.
//     Se a pessoa editou o texto à mão, a IA parte da versão dela.
//
// Regerar = outra versão para o mesmo pedido. Enviar pede confirmação (não tem
// volta) e registra o envio na tarefa.
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowUp, Bold, CheckCircle2, Copy, Eye, Italic, Mail, PencilLine, RefreshCw, Send, Sparkles } from 'lucide-react'
import { Modal } from '@/components/ui/Modal'
import { Button } from '@/components/ui/Button'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { Field, Input, Textarea } from '@/components/ui/Field'
import { Segmented } from '@/components/ui/Segmented'
import { useToast } from '@/components/ui/Toast'
import { Aviso } from '@/components/operacional/Pecas'
import { cn } from '@/lib/cn'
import { copiarTexto } from '@/lib/copiar'
import { formatCNJ } from '@/lib/format'
import { invokeFunction } from '@/lib/functions'
import { apagarRascunhoDoEmail, guardarRascunhoDoEmail, lerRascunhoDoEmail } from '@/lib/rascunhoDoEmail'
import type { Apenso, Processo } from '@/lib/types'
import {
  alternarMarca,
  conferirEnvio,
  enderecosDoCampo,
  htmlDoCorpo,
  temMarcas,
  textoSemMarcas,
  type Destino,
  type TurnoDaConversa,
} from '../../supabase/functions/_shared/emailDaTarefa.ts'

export interface TarefaDoEmailNaTela {
  id: number | string
  tipo: string | null
  notes: string | null
  processo: string
  start_date: string | null
  date_deadline: string | null
}

interface Orgao {
  rotulo: string
  cadastrado: boolean
  serventia_email: string
  gabinete_email: string
}

interface RespostaContexto {
  remetente: string
  remetente_nome: string
  assinatura: string
  gmail_configurado: boolean
  orgao: Orgao
  envios: { destinatario: string; assunto: string; enviado_por: string | null; enviado_em: string }[]
}

interface RespostaRedacao {
  assunto: string
  corpo: string
  destino: Destino
  motivo_destino: string
  resposta: string
  para: string
  destino_do_email: Destino
  orgao: Orgao
  avisos: string[]
  modelo?: string
}

const SUGESTOES = ['Mais curto e direto', 'Mais contexto do processo', 'Enviar ao gabinete', 'Tom mais urgente, sem perder a cordialidade']

const quando = (iso: string) =>
  new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })

export function EmailDaTarefaModal({
  open,
  onClose,
  tarefa,
  processo,
  apenso,
}: {
  open: boolean
  onClose: () => void
  tarefa: TarefaDoEmailNaTela | null
  /** O crédito da tarefa (o pai, se a tarefa é de apenso), resolvido pela lista. */
  processo: Processo | null
  /** O apenso, quando os autos da tarefa são os dele. */
  apenso: Apenso | null
}) {
  const toast = useToast()
  const qc = useQueryClient()
  const tarefaId = tarefa ? String(tarefa.id) : null

  const [para, setPara] = useState('')
  const [cc, setCc] = useState('')
  const [cco, setCco] = useState('')
  const [mostrarCopias, setMostrarCopias] = useState(false)
  const [previa, setPrevia] = useState(false)
  const campoDoCorpo = useRef<HTMLTextAreaElement>(null)
  const [assunto, setAssunto] = useState('')
  const [corpo, setCorpo] = useState('')
  const [destino, setDestino] = useState<Destino>('serventia')
  const [avisos, setAvisos] = useState<string[]>([])
  const [conversa, setConversa] = useState<TurnoDaConversa[]>([])
  const [orgaoDaRedacao, setOrgaoDaRedacao] = useState<Orgao | null>(null)
  const [mensagem, setMensagem] = useState('')
  const [gerando, setGerando] = useState(false)
  const [erro, setErro] = useState<string | null>(null)
  const [confirmar, setConfirmar] = useState(false)
  const [enviando, setEnviando] = useState(false)

  // A abertura em curso: resposta de uma redação pedida em OUTRA abertura (ou
  // outra tarefa) chega e é descartada — nunca escreve o e-mail de uma tarefa na
  // janela de outra.
  const abertura = useRef(0)
  const fimDaConversa = useRef<HTMLDivElement>(null)
  const abertoRef = useRef(open)
  abertoRef.current = open

  const contexto = useQuery({
    queryKey: ['email-tarefa-contexto', tarefaId, processo?.id ?? null, apenso?.id ?? null],
    enabled: open && !!tarefa,
    staleTime: 60_000,
    queryFn: () =>
      invokeFunction<RespostaContexto>('email-tarefa', {
        action: 'contexto',
        tarefa_id: tarefaId,
        processo_id: processo?.id ?? null,
        apenso_id: apenso?.id ?? null,
      }),
  })
  const orgao = orgaoDaRedacao ?? contexto.data?.orgao ?? null
  const assinatura = contexto.data?.assinatura ?? ''

  async function gerar(base: TurnoDaConversa[], atual: { assunto: string; corpo: string } | null) {
    if (!tarefa) return
    const minha = abertura.current
    setGerando(true)
    setErro(null)
    try {
      const r = await invokeFunction<RespostaRedacao>('email-tarefa', {
        action: 'redigir',
        tarefa: {
          tipo: tarefa.tipo,
          notes: tarefa.notes,
          processo: tarefa.processo,
          start_date: tarefa.start_date,
          date_deadline: tarefa.date_deadline,
        },
        processo_id: processo?.id ?? null,
        apenso_id: apenso?.id ?? null,
        conversa: base,
        atual,
      })
      const novaConversa: TurnoDaConversa[] = [
        ...base,
        { papel: 'ia', texto: r.resposta || 'E-mail redigido.', rascunho: { destino: r.destino, assunto: r.assunto, corpo: r.corpo } },
      ]
      const extra = r.modelo && !r.modelo.startsWith('claude-opus-5-5') ? [`Redigido pelo modelo substituto (${r.modelo}).`] : []
      const novosAvisos = [...(r.avisos ?? []), ...extra]
      // A REDAÇÃO PAGA NÃO SE PERDE: se a janela fechou enquanto a IA escrevia,
      // o resultado vai para o rascunho DESTA tarefa, e reabrir o devolve.
      if (minha !== abertura.current || !abertoRef.current) {
        guardarRascunhoDoEmail(String(tarefa.id), {
          para: r.para,
          cc,
          cco,
          assunto: r.assunto,
          corpo: r.corpo,
          destino: r.destino_do_email,
          conversa: novaConversa,
          avisos: novosAvisos,
        })
        if (minha !== abertura.current) return
      }
      setConversa(novaConversa)
      setAssunto(r.assunto)
      setCorpo(r.corpo)
      setDestino(r.destino_do_email)
      if (r.para) setPara(r.para)
      setOrgaoDaRedacao(r.orgao)
      setAvisos(novosAvisos)
    } catch (e) {
      if (minha !== abertura.current) return
      const msg = (e as Error).message
      setErro(msg)
      // O pedido que falhou volta para a caixa, para tentar de novo sem redigitar.
      const ultimo = base[base.length - 1]
      if (ultimo?.papel === 'usuario') {
        setConversa(base.slice(0, -1))
        setMensagem(ultimo.texto)
      }
    } finally {
      if (minha === abertura.current) setGerando(false)
    }
  }

  // ABRIR: o rascunho guardado desta tarefa, se houver; senão, a primeira
  // redação começa sozinha (a pessoa clicou em "Gerar e-mail").
  useEffect(() => {
    if (!open || !tarefa) return
    abertura.current += 1
    setMensagem('')
    setErro(null)
    setOrgaoDaRedacao(null)
    const r = lerRascunhoDoEmail(String(tarefa.id))
    setPrevia(false)
    if (r) {
      setPara(r.para)
      setCc(r.cc ?? '')
      setCco(r.cco ?? '')
      setMostrarCopias(!!(r.cc || r.cco))
      setAssunto(r.assunto)
      setCorpo(r.corpo)
      setDestino(r.destino)
      setConversa(r.conversa)
      setAvisos(r.avisos)
      setGerando(false)
      return
    }
    setPara('')
    setCc('')
    setCco('')
    setMostrarCopias(false)
    setAssunto('')
    setCorpo('')
    setDestino('serventia')
    setConversa([])
    setAvisos([])
    void gerar([], null)
    // `gerar` lê o estado da abertura; rodar só quando a janela abre.
  }, [open, tarefa?.id])

  // O rascunho acompanha cada mudança (só com algo escrito).
  useEffect(() => {
    if (!open || !tarefaId || (!corpo.trim() && conversa.length === 0)) return
    guardarRascunhoDoEmail(tarefaId, { para, cc, cco, assunto, corpo, destino, conversa, avisos })
  }, [open, tarefaId, para, cc, cco, assunto, corpo, destino, conversa, avisos])

  useEffect(() => {
    fimDaConversa.current?.scrollIntoView({ block: 'end' })
  }, [conversa.length, gerando])

  function pedir(texto: string) {
    const t = texto.trim()
    if (!t || gerando) return
    const base: TurnoDaConversa[] = [...conversa, { papel: 'usuario', texto: t }]
    setConversa(base)
    setMensagem('')
    void gerar(base, corpo.trim() ? { assunto, corpo } : null)
  }

  function regerar() {
    if (gerando) return
    // Outra versão para o MESMO pedido: sai a última resposta da IA, e o pedido
    // que a originou vai de novo.
    const base = conversa[conversa.length - 1]?.papel === 'ia' ? conversa.slice(0, -1) : conversa
    setConversa(base)
    void gerar(base, null)
  }

  function trocarDestino(d: Destino) {
    setDestino(d)
    const email = d === 'serventia' ? orgao?.serventia_email : orgao?.gabinete_email
    if (email) setPara(email)
  }

  const conferencia = conferirEnvio({ para, cc, cco, assunto, corpo, assinatura })
  const temEmail = corpo.trim() !== ''
  const podeEnviar = temEmail && !gerando && conferencia.erros.length === 0 && !!contexto.data?.gmail_configurado

  async function enviar() {
    if (!tarefa) return
    setEnviando(true)
    try {
      const r = await invokeFunction<{ ok: boolean; aviso?: string | null }>('email-tarefa', {
        action: 'enviar',
        tarefa_id: tarefaId,
        processo_id: processo?.id ?? null,
        numero: apenso?.numero || processo?.numero_cnj || tarefa.processo,
        para,
        cc,
        cco,
        assunto,
        corpo,
      })
      apagarRascunhoDoEmail(tarefaId)
      toast.success(`E-mail enviado para ${para}.`)
      if (r.aviso) toast.info(r.aviso)
      void qc.invalidateQueries({ queryKey: ['email-tarefa-contexto', tarefaId] })
      setConfirmar(false)
      onClose()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setEnviando(false)
    }
  }

  // NEGRITO E ITÁLICO: os botões e o Ctrl+B / Ctrl+I põem (ou tiram) a marca
  // em volta da seleção; o envio transforma as marcas em formatação.
  function marcar(marca: '**' | '*') {
    const el = campoDoCorpo.current
    if (!el || gerando) return
    const r = alternarMarca(corpo, el.selectionStart, el.selectionEnd, marca)
    setCorpo(r.texto)
    requestAnimationFrame(() => {
      el.focus()
      el.setSelectionRange(r.inicio, r.fim)
    })
  }

  function atalhoDoCorpo(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return
    const k = e.key.toLowerCase()
    if (k === 'b' || k === 'i') {
      e.preventDefault()
      marcar(k === 'b' ? '**' : '*')
    }
  }

  async function copiar() {
    // Com formatação, vai também em HTML: colado no Gmail, sai em negrito.
    const cabecalho = [
      `Para: ${para}`,
      enderecosDoCampo(cc).length ? `Cc: ${cc}` : '',
      enderecosDoCampo(cco).length ? `Cco: ${cco}` : '',
      `Assunto: ${assunto}`,
    ]
      .filter(Boolean)
      .join('\n')
    if (temMarcas(corpo) && typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
      try {
        const cab = cabecalho.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>')
        await navigator.clipboard.write([
          new ClipboardItem({
            'text/plain': new Blob([`${cabecalho}\n\n${textoSemMarcas(corpo)}`], { type: 'text/plain' }),
            'text/html': new Blob([`<p>${cab}</p>${htmlDoCorpo(corpo)}`], { type: 'text/html' }),
          }),
        ])
        toast.success('E-mail copiado, com a formatação.')
        return
      } catch {
        /* cai na cópia em texto */
      }
    }
    const ok = await copiarTexto(`${cabecalho}\n\n${textoSemMarcas(corpo)}`)
    if (ok) toast.success('E-mail copiado.')
    else toast.error('Não foi possível copiar.')
  }

  const numero = apenso?.numero || processo?.numero_cnj || tarefa?.processo || ''
  const remetente = contexto.data
    ? contexto.data.remetente_nome
      ? `${contexto.data.remetente_nome} <${contexto.data.remetente}>`
      : contexto.data.remetente
    : '…'
  const envios = contexto.data?.envios ?? []

  const emailDoDestino = destino === 'serventia' ? orgao?.serventia_email : orgao?.gabinete_email
  const origemDoPara =
    para && emailDoDestino && para.trim() === emailDoDestino
      ? `E-mail ${destino === 'serventia' ? 'da serventia' : 'do gabinete'}${orgao?.rotulo ? ` da ${orgao.rotulo}` : ''}, da aba Contatos.`
      : orgao && !orgao.cadastrado && orgao.rotulo
        ? `A ${orgao.rotulo} não está na aba Contatos — informe o e-mail.`
        : undefined

  return (
    <>
      <Modal
        open={open}
        onClose={onClose}
        size="xl"
        title={
          <span className="inline-flex items-center gap-s2">
            <Mail className="h-[18px] w-[18px] text-marca-texto" aria-hidden="true" />
            E-mail ao juízo
          </span>
        }
        description={
          <>
            {numero ? <span className="font-medium tabular-nums">{formatCNJ(numero)}</span> : null}
            {tarefa?.tipo ? <> · {tarefa.tipo}</> : null}
          </>
        }
        rodapeInicio={
          <div className="flex items-center gap-s2">
            <Button variant="ghost" size="sm" icon={<RefreshCw className="h-[14px] w-[14px]" />} onClick={regerar} disabled={gerando}>
              Regerar
            </Button>
            <Button variant="ghost" size="sm" icon={<Copy className="h-[14px] w-[14px]" />} onClick={copiar} disabled={!temEmail}>
              Copiar
            </Button>
          </div>
        }
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              Fechar
            </Button>
            <Button
              icon={<Send className="h-[15px] w-[15px]" />}
              disabled={!podeEnviar}
              onClick={() => setConfirmar(true)}
              title={
                contexto.data && !contexto.data.gmail_configurado
                  ? 'O Gmail do remetente ainda não foi conectado (Configurações → E-mail das tarefas).'
                  : conferencia.erros[0]
              }
            >
              Enviar e-mail
            </Button>
          </>
        }
      >
        <div className="grid gap-s4 lg:grid-cols-[minmax(0,1fr)_320px]">
          {/* O E-MAIL */}
          <div className="min-w-0 space-y-s3">
            {contexto.data && !contexto.data.gmail_configurado ? (
              <Aviso tom="aviso">
                O Gmail do remetente ainda não foi conectado: dá para redigir e copiar, mas não enviar. O administrador
                informa a senha de app em Configurações → E-mail das tarefas.
              </Aviso>
            ) : null}
            {envios.length > 0 ? (
              <Aviso tom="info">
                <p className="font-medium">Esta tarefa já teve e-mail enviado:</p>
                <ul className="space-y-s0.5 text-sm text-texto-2">
                  {envios.slice(0, 3).map((e) => (
                    <li key={e.enviado_em}>
                      {quando(e.enviado_em)} — para {e.destinatario}
                      {e.enviado_por ? `, por ${e.enviado_por}` : ''}
                    </li>
                  ))}
                </ul>
              </Aviso>
            ) : null}

            <dl className="grid grid-cols-[56px_minmax(0,1fr)] items-center gap-x-s3 gap-y-s1 text-sm">
              <dt className="text-texto-3">De</dt>
              <dd className="truncate text-texto-2">{remetente}</dd>
            </dl>

            <Field label="Para" hint={origemDoPara}>
              <div className="flex flex-col gap-s2 sm:flex-row sm:items-center">
                <Input
                  value={para}
                  onChange={(e) => setPara(e.target.value)}
                  placeholder="e-mail do órgão"
                  inputMode="email"
                  className="min-w-0 flex-1"
                />
                <Segmented
                  ariaLabel="Destino do e-mail"
                  items={[
                    { key: 'serventia', label: 'Serventia' },
                    { key: 'gabinete', label: 'Gabinete' },
                  ]}
                  value={destino}
                  onChange={(k) => trocarDestino(k as Destino)}
                />
              </div>
            </Field>

            {mostrarCopias ? (
              <div className="grid gap-s3 sm:grid-cols-2">
                <Field label="Cc" hint="Com cópia: todos veem." error={conferencia.erros.find((e) => / em Cc:|em Cc\./.test(e))}>
                  <Input
                    value={cc}
                    onChange={(e) => setCc(e.target.value)}
                    placeholder="e-mails, separados por vírgula"
                    inputMode="email"
                  />
                </Field>
                <Field
                  label="Cco"
                  hint="Com cópia oculta: os outros não veem."
                  error={conferencia.erros.find((e) => / em Cco:|em Cco\./.test(e))}
                >
                  <Input
                    value={cco}
                    onChange={(e) => setCco(e.target.value)}
                    placeholder="e-mails, separados por vírgula"
                    inputMode="email"
                  />
                </Field>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setMostrarCopias(true)}
                className="-mt-s2 self-start text-sm font-medium text-marca-texto hover:underline"
              >
                Adicionar Cc / Cco
              </button>
            )}

            <Field label="Assunto">
              <Input value={assunto} onChange={(e) => setAssunto(e.target.value)} disabled={gerando && !temEmail} />
            </Field>

            <Field
              label="Mensagem"
              hint={
                assinatura
                  ? 'O remetente e a assinatura (no fim do texto) são definidos pelo administrador em Configurações → E-mail das tarefas.'
                  : undefined
              }
            >
              {gerando && !temEmail ? (
                <div className="flex min-h-[320px] flex-col items-center justify-center gap-s2 rounded-campo border border-dashed border-borda bg-superficie-2/50 px-s4 text-center">
                  <Sparkles className="h-[20px] w-[20px] animate-pulse text-marca-texto" aria-hidden="true" />
                  <p className="text-corpo font-medium text-texto">Redigindo o e-mail…</p>
                  <p className="max-w-[420px] text-sm text-texto-3">
                    A IA está lendo a tarefa, os andamentos do processo e o cadastro do crédito. Costuma levar menos de um
                    minuto.
                  </p>
                </div>
              ) : (
                <div className="flex flex-col gap-s1.5">
                  <div className="flex flex-wrap items-center gap-s1" role="toolbar" aria-label="Formatação do texto">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => marcar('**')}
                      disabled={gerando || previa}
                      title="Negrito (Ctrl+B): põe **asteriscos duplos** em volta do trecho"
                      aria-label="Negrito"
                      icon={<Bold className="h-[15px] w-[15px]" />}
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => marcar('*')}
                      disabled={gerando || previa}
                      title="Itálico (Ctrl+I): põe *um asterisco* em volta do trecho"
                      aria-label="Itálico"
                      icon={<Italic className="h-[15px] w-[15px]" />}
                    />
                    <span className="text-xs text-texto-3">
                      Selecione o trecho e clique. No envio, sai formatado.
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="ml-auto"
                      onClick={() => setPrevia((v) => !v)}
                      icon={previa ? <PencilLine className="h-[15px] w-[15px]" /> : <Eye className="h-[15px] w-[15px]" />}
                    >
                      {previa ? 'Editar' : 'Ver como sai'}
                    </Button>
                  </div>
                  {previa ? (
                    <div
                      className="min-h-[320px] overflow-auto rounded-campo border border-borda bg-superficie px-s3 py-s2"
                      // O HTML vem de htmlDoCorpo, que escapa todo o texto antes de pôr as marcas.
                      dangerouslySetInnerHTML={{ __html: htmlDoCorpo(corpo) }}
                    />
                  ) : (
                    <Textarea
                      ref={campoDoCorpo}
                      value={corpo}
                      onChange={(e) => setCorpo(e.target.value)}
                      onKeyDown={atalhoDoCorpo}
                      rows={18}
                      className={cn('min-h-[320px] leading-relaxed', gerando && 'opacity-60')}
                      readOnly={gerando}
                    />
                  )}
                </div>
              )}
            </Field>

            {erro ? (
              <Aviso tom="perigo" papel="alert">
                {erro}
              </Aviso>
            ) : null}
            {[...avisos, ...(temEmail ? conferencia.avisos : [])].length > 0 ? (
              <Aviso tom="aviso">
                <ul className="space-y-s1">
                  {[...avisos, ...(temEmail ? conferencia.avisos : [])].map((a) => (
                    <li key={a}>{a}</li>
                  ))}
                </ul>
              </Aviso>
            ) : null}
          </div>

          {/* A CONVERSA COM A IA */}
          <section
            aria-label="Conversa com a IA"
            // NO LARGO, O CHAT FICA À VISTA enquanto o e-mail rola: preso ao topo da
            // janela e da altura da tela, com a caixa de pedido sempre embaixo.
            className="flex h-[420px] flex-col rounded-cartao border border-borda bg-superficie-2/40 lg:sticky lg:top-0 lg:h-[min(600px,calc(100dvh-200px))] lg:self-start"
          >
            <header className="flex items-center gap-s2 border-b border-borda px-s3 py-s2">
              <Sparkles className="h-[15px] w-[15px] text-marca-texto" aria-hidden="true" />
              <h3 className="font-display text-sm font-semibold text-texto">Ajustar com a IA</h3>
              <span className="ml-auto text-xs text-texto-3">Opus 5.5</span>
            </header>

            <div className="flex-1 space-y-s2 overflow-y-auto px-s3 py-s3 scrollbar-thin" aria-live="polite">
              {conversa.length === 0 && !gerando ? (
                <p className="text-sm text-texto-3">
                  Peça ajustes como numa conversa: dê contexto que não está nos andamentos, corrija um fato, mude o tom ou
                  o destino. A IA devolve o e-mail inteiro atualizado.
                </p>
              ) : null}
              {conversa.map((t, i) =>
                t.papel === 'usuario' ? (
                  <div key={i} className="ml-s6 rounded-cartao rounded-br-[4px] bg-marca px-s3 py-s2 text-sm text-white">
                    {t.texto}
                  </div>
                ) : (
                  <div key={i} className="mr-s4 flex gap-s2 text-sm text-texto">
                    <CheckCircle2 className="mt-[2px] h-[14px] w-[14px] shrink-0 text-marca-texto" aria-hidden="true" />
                    <p className="min-w-0">{t.texto}</p>
                  </div>
                ),
              )}
              {gerando ? (
                <div className="mr-s4 flex items-center gap-s2 text-sm text-texto-3">
                  <RefreshCw className="h-[14px] w-[14px] animate-spin" aria-hidden="true" />
                  {conversa.length === 0 ? 'Lendo o caso e redigindo…' : 'Reescrevendo o e-mail…'}
                </div>
              ) : null}
              <div ref={fimDaConversa} />
            </div>

            {temEmail && !gerando && conversa.filter((t) => t.papel === 'usuario').length === 0 ? (
              <div className="flex flex-wrap gap-s1 px-s3 pb-s2">
                {SUGESTOES.map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => pedir(s)}
                    className="rounded-selo border border-borda bg-superficie px-s2 py-[3px] text-xs text-texto-2 transition-colors hover:border-marca-viva hover:text-marca-texto"
                  >
                    {s}
                  </button>
                ))}
              </div>
            ) : null}

            <form
              className="flex items-end gap-s2 border-t border-borda p-s2"
              onSubmit={(e: FormEvent) => {
                e.preventDefault()
                pedir(mensagem)
              }}
            >
              <Textarea
                value={mensagem}
                onChange={(e) => setMensagem(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault()
                    pedir(mensagem)
                  }
                }}
                rows={2}
                placeholder="Ex.: mencione que a petição de 10/11 segue sem apreciação"
                aria-label="Pedido à IA"
                className="min-h-0 flex-1 resize-none text-sm"
              />
              <Button
                type="submit"
                size="sm"
                aria-label="Enviar pedido à IA"
                disabled={gerando || !mensagem.trim()}
                icon={<ArrowUp className="h-[15px] w-[15px]" />}
              />
            </form>
          </section>
        </div>
      </Modal>

      <ConfirmDialog
        open={confirmar}
        title="Enviar o e-mail?"
        message={
          <div className="space-y-s2 text-corpo">
            <p>
              De <strong>{contexto.data?.remetente}</strong> para <strong>{para}</strong>.
            </p>
            {enderecosDoCampo(cc).length ? (
              <p className="text-texto-2">
                Cc: <strong>{enderecosDoCampo(cc).join(', ')}</strong>
              </p>
            ) : null}
            {enderecosDoCampo(cco).length ? (
              <p className="text-texto-2">
                Cco (oculta): <strong>{enderecosDoCampo(cco).join(', ')}</strong>
              </p>
            ) : null}
            <p className="text-texto-2">“{assunto}”</p>
            {conferencia.avisos.length ? <p className="text-aviso">{conferencia.avisos.join(' ')}</p> : null}
            <p className="text-texto-3">O envio não tem volta.</p>
          </div>
        }
        confirmLabel="Enviar"
        iconeDoBotao={<Send className="h-[15px] w-[15px]" />}
        loading={enviando}
        onConfirm={enviar}
        onClose={() => setConfirmar(false)}
      />
    </>
  )
}
