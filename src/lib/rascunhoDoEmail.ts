// O RASCUNHO DO E-MAIL DA TAREFA, guardado no navegador por tarefa — o mesmo
// raciocínio do rascunho da petição (lib/rascunhoDaPeticao.ts): cada redação é
// uma chamada paga ao Opus e dezenas de segundos, e a conversa com a IA não pode
// sumir porque a janela fechou ou a página recarregou.
//
// Reabrir o e-mail DA MESMA TAREFA devolve o rascunho e a conversa, sem chamar a
// IA de novo. Enviar apaga. Vence em 7 dias (o processo andou). Sem
// armazenamento, a janela funciona igual, só sem guardar.
import type { Armazenamento } from './preferencias'
import type { Destino, TurnoDaConversa } from '../../supabase/functions/_shared/emailDaTarefa.ts'

const PREFIXO = 'credijuris.email.rascunho.'
export const VALIDADE_DO_RASCUNHO_DO_EMAIL_MS = 7 * 24 * 60 * 60 * 1000

export interface RascunhoDoEmail {
  para: string
  /** Com cópia e com cópia oculta (10/12/2026): rascunhos antigos vêm sem, e valem ''. */
  cc?: string
  cco?: string
  assunto: string
  corpo: string
  destino: Destino
  conversa: TurnoDaConversa[]
  avisos: string[]
  em: number
}

function armazenamentoPadrao(): Armazenamento | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage
  } catch {
    return null
  }
}

const ehTexto = (v: unknown): v is string => typeof v === 'string'

function turnoValido(v: unknown): TurnoDaConversa | null {
  if (!v || typeof v !== 'object') return null
  const t = v as Record<string, unknown>
  if ((t.papel !== 'usuario' && t.papel !== 'ia') || !ehTexto(t.texto)) return null
  const r = t.rascunho as Record<string, unknown> | null | undefined
  const rascunho =
    r && ehTexto(r.assunto) && ehTexto(r.corpo)
      ? { destino: (r.destino === 'gabinete' ? 'gabinete' : 'serventia') as Destino, assunto: r.assunto, corpo: r.corpo }
      : null
  if (t.papel === 'ia' && !rascunho) return null
  return { papel: t.papel, texto: t.texto, rascunho }
}

export function lerRascunhoDoEmail(
  tarefaId: string | null | undefined,
  agora: number = Date.now(),
  armazenamento: Armazenamento | null = armazenamentoPadrao(),
): RascunhoDoEmail | null {
  if (!tarefaId || !armazenamento) return null
  try {
    const bruto = armazenamento.getItem(PREFIXO + tarefaId)
    if (!bruto) return null
    const v = JSON.parse(bruto) as Record<string, unknown>
    const em = typeof v?.em === 'number' ? v.em : 0
    if (agora - em > VALIDADE_DO_RASCUNHO_DO_EMAIL_MS) {
      armazenamento.removeItem(PREFIXO + tarefaId)
      return null
    }
    if (!ehTexto(v.para) || !ehTexto(v.assunto) || !ehTexto(v.corpo) || !Array.isArray(v.conversa)) return null
    const conversa = v.conversa.map(turnoValido).filter((t): t is TurnoDaConversa => !!t)
    if (!v.corpo.trim() && conversa.length === 0) return null
    return {
      para: v.para,
      cc: ehTexto(v.cc) ? v.cc : '',
      cco: ehTexto(v.cco) ? v.cco : '',
      assunto: v.assunto,
      corpo: v.corpo,
      destino: v.destino === 'gabinete' ? 'gabinete' : 'serventia',
      conversa,
      avisos: Array.isArray(v.avisos) ? v.avisos.filter(ehTexto) : [],
      em,
    }
  } catch {
    return null
  }
}

export function guardarRascunhoDoEmail(
  tarefaId: string | null | undefined,
  rascunho: Omit<RascunhoDoEmail, 'em'>,
  agora: number = Date.now(),
  armazenamento: Armazenamento | null = armazenamentoPadrao(),
): void {
  if (!tarefaId || !armazenamento) return
  try {
    armazenamento.setItem(PREFIXO + tarefaId, JSON.stringify({ ...rascunho, em: agora }))
  } catch {
    /* sem espaço ou bloqueado: segue sem guardar */
  }
}

export function apagarRascunhoDoEmail(
  tarefaId: string | null | undefined,
  armazenamento: Armazenamento | null = armazenamentoPadrao(),
): void {
  if (!tarefaId || !armazenamento) return
  try {
    armazenamento.removeItem(PREFIXO + tarefaId)
  } catch {
    /* nada a fazer */
  }
}
