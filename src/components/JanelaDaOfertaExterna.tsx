import { useId, useState } from 'react'
import { Modal } from '@/components/ui/Modal'
import { Button } from '@/components/ui/Button'
import { Field, Input } from '@/components/ui/Field'
import { CaixaDeAviso } from '@/components/analise/Pecas'
import { LIMITE_DA_OFERTA_EXTERNA } from '../../supabase/functions/_shared/cotacaoDoFundo.ts'

/**
 * A OFERTA EXTERNA, EDITADA PELA PLATAFORMA (11/12/2026, pedido do dono): o que
 * o credor já recebeu de outro comprador. O texto vai para o campo "Oferta
 * externa" (ou "Oferta anterior") da aba "Cotações/propostas" do card no Kommo,
 * pela `kommo-etiquetar` (`acao: 'oferta-externa'`). Vazio apaga.
 *
 * TEXTO LIVRE, como o campo do Kommo: "R$ 150.000,00 — PJUS, 20/11". A tela lê
 * o valor em reais do meio do texto (ver `ofertaAnterior`).
 */
export function JanelaDaOfertaExterna({
  credor,
  inicial,
  onGravar,
  onFechar,
}: {
  /** O nome do credor, para o subtítulo. */
  credor: string
  /** O que o campo tem hoje ('' se vazio). */
  inicial: string
  /** Grava; LANÇA com a mensagem quando falha (a janela a mostra e fica aberta). */
  onGravar: (texto: string) => Promise<void>
  onFechar: () => void
}) {
  const [texto, setTexto] = useState(inicial)
  const [enviando, setEnviando] = useState(false)
  const [erro, setErro] = useState<string | null>(null)
  const formId = useId()
  const sujo = texto.trim() !== inicial.trim()
  const apagando = !texto.trim() && !!inicial.trim()

  async function gravar() {
    if (enviando || !sujo) return
    setEnviando(true)
    setErro(null)
    try {
      await onGravar(texto.trim())
    } catch (e) {
      setErro((e as Error).message)
    } finally {
      setEnviando(false)
    }
  }

  return (
    <Modal
      open
      onClose={() => {
        if (!enviando) onFechar()
      }}
      dirty={sujo && !enviando}
      size="md"
      title="Oferta externa"
      description={
        <>
          {credor} · o que o credor já recebeu de outro comprador. Vai para o campo do card no Kommo.
        </>
      }
      footer={
        <div className="flex gap-s2">
          <Button variant="ghost" onClick={onFechar} disabled={enviando}>
            Cancelar
          </Button>
          <Button
            type="submit"
            form={formId}
            loading={enviando}
            disabled={!sujo}
            variant={apagando ? 'danger' : 'primary'}
          >
            {apagando ? 'Apagar' : 'Gravar'}
          </Button>
        </div>
      }
    >
      <form
        id={formId}
        noValidate
        className="space-y-s4"
        onSubmit={(e) => {
          e.preventDefault()
          void gravar()
        }}
      >
        <Field
          label="Oferta externa"
          hint="Valor e, se quiser, quem ofereceu e quando. Ex.: R$ 150.000,00 — PJUS, 20/11. Deixe vazio para apagar."
        >
          <Input
            autoFocus
            value={texto}
            maxLength={LIMITE_DA_OFERTA_EXTERNA}
            placeholder="R$ 150.000,00 — PJUS, 20/11"
            onChange={(e) => setTexto(e.target.value)}
          />
        </Field>
        {erro && (
          <CaixaDeAviso tom="perigo" role="alert">
            {erro}
          </CaixaDeAviso>
        )}
      </form>
    </Modal>
  )
}
