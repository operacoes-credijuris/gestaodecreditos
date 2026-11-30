// portal-documentos — os documentos do parceiro de um card: listar, baixar e
// anexar, na subpasta "Parceiro" da pasta da análise no Drive (a mesma pasta
// que o "Executar análise" cria; achada ou criada como a "Certidões").
//
// QUEM CHAMA É O SERVIDOR DO PORTAL, com `x-portal-secret` (PORTAL_SERVICE_SECRET),
// como a portal-criar-credito. O portal é quem sabe de que escritório é cada
// card (pelos apelidos do cadastro dele) e confere isso antes de chamar; aqui
// a função confere que o card existe e que o arquivo pedido está na subpasta.
//
// USO (POST, JSON):
//   { acao: 'listar', kommo_lead_id }                          → { documentos: [...] }
//   { acao: 'baixar', kommo_lead_id, arquivo_id }              → { nome, tipo, base64 }
//   { acao: 'anexar', kommo_lead_id, enviado_por, arquivo: { nome, base64 } } → { arquivo_id, avisos }
//
// Nenhum link do Drive sai daqui: o parceiro baixa pelo portal. Arquivo só PDF,
// JPEG ou PNG (pelo conteúdo), até 10 MB. Anexar nunca substitui um arquivo de
// mesmo nome (o da equipe, por exemplo): cria outro.

import { jsonResponse } from '../_shared/cors.ts'
import { serviceClient } from '../_shared/auth.ts'
import { driveFindChild, driveFindOrCreateFolder, driveUploadBytes, FOLDER_MIME } from '../_shared/credijuris.ts'
import { contaKommo } from '../_shared/segredos.ts'
import { postarNotas } from '../_shared/anotarNoKommo.ts'
import { pastaDaAnaliseDoCard, tokenDoGoogle } from '../_shared/pastaDoCard.ts'
import { pastaGravada } from '../_shared/pastaDaAnalise.ts'
import {
  bytesParaBase64,
  DOCUMENTO_MAX_BYTES,
  documentoDaLista,
  lerPedidoDeDocumentos,
  notaDoDocumento,
  segredoConfere,
  SUBPASTA_PARCEIRO,
} from '../_shared/portalDoParceiro.ts'

const DRIVE = 'https://www.googleapis.com/drive/v3/files'
const nomeDoErro = (e: unknown) => (e instanceof Error ? e.name : 'erro')

/**
 * A subpasta "Parceiro" do card. Para ANEXAR, achada ou criada (com a pasta da
 * análise, se o card ainda não tiver). Para LER, só achada: abrir a aba de
 * documentos no portal não cria pasta nenhuma no Drive. Sem pasta, null.
 */
async function subpastaDoParceiro(
  svc: ReturnType<typeof serviceClient>,
  leadId: number,
  criar: boolean,
): Promise<{ token: string; pastaId: string } | null> {
  if (criar) {
    const analise = await pastaDaAnaliseDoCard(svc, leadId)
    const pastaId = await driveFindOrCreateFolder(analise.token, SUBPASTA_PARCEIRO, analise.pastaId)
    return { token: analise.token, pastaId }
  }
  const { data } = await svc.from('kommo_leads').select('drive_pasta_id').eq('kommo_lead_id', leadId).maybeSingle()
  const pastaDoCard = pastaGravada((data as { drive_pasta_id?: string | null } | null)?.drive_pasta_id)
  if (!pastaDoCard) return null
  const token = await tokenDoGoogle()
  const sub = await driveFindChild(token, SUBPASTA_PARCEIRO, pastaDoCard, FOLDER_MIME)
  return sub?.id ? { token, pastaId: sub.id } : null
}

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') return jsonResponse({ erro: 'metodo_nao_permitido' }, 405)
  if (!(await segredoConfere(req.headers.get('x-portal-secret'), Deno.env.get('PORTAL_SERVICE_SECRET')))) {
    return jsonResponse({ erro: 'nao_autorizado' }, 401)
  }
  const lido = lerPedidoDeDocumentos(await req.json().catch(() => null))
  if (!lido.ok) return jsonResponse({ erro: 'entrada_invalida', campos: lido.campos }, 422)
  const pedido = lido.pedido

  const svc = serviceClient()
  const { data: card } = await svc.from('kommo_leads').select('kommo_lead_id').eq('kommo_lead_id', pedido.leadId).maybeSingle()
  if (!card) return jsonResponse({ erro: 'card_nao_encontrado' }, 404)

  let pasta: { token: string; pastaId: string } | null
  try {
    pasta = await subpastaDoParceiro(svc, pedido.leadId, pedido.acao === 'anexar')
  } catch (e) {
    console.error('portal-documentos: sem a pasta do card', pedido.leadId, nomeDoErro(e))
    return jsonResponse({ erro: 'drive_indisponivel' }, 502)
  }
  // Card sem a subpasta ainda: nada a listar, nada a baixar
  if (!pasta) {
    return pedido.acao === 'listar' ? jsonResponse({ documentos: [] }) : jsonResponse({ erro: 'arquivo_nao_encontrado' }, 404)
  }
  const auth = { Authorization: `Bearer ${pasta.token}` }

  try {
    if (pedido.acao === 'listar') {
      const params = new URLSearchParams({
        q: `'${pasta.pastaId}' in parents and trashed = false and mimeType != '${FOLDER_MIME}'`,
        fields: 'files(id,name,mimeType,size,createdTime)',
        orderBy: 'createdTime desc',
        pageSize: '200',
        includeItemsFromAllDrives: 'true',
        supportsAllDrives: 'true',
      })
      const r = await fetch(`${DRIVE}?${params}`, { headers: auth })
      if (!r.ok) return jsonResponse({ erro: 'drive_indisponivel' }, 502)
      const corpo = (await r.json()) as { files?: Parameters<typeof documentoDaLista>[0][] }
      return jsonResponse({ documentos: (corpo.files ?? []).map(documentoDaLista) })
    }

    if (pedido.acao === 'baixar') {
      // O arquivo tem de estar NA subpasta deste card: um id de outra pasta é 404
      const meta = await fetch(`${DRIVE}/${pedido.arquivoId}?fields=name,mimeType,size,parents,trashed&supportsAllDrives=true`, { headers: auth })
      if (!meta.ok) return jsonResponse({ erro: 'arquivo_nao_encontrado' }, 404)
      const f = (await meta.json()) as { name?: string; mimeType?: string; size?: string; parents?: string[]; trashed?: boolean }
      if (f.trashed || !(f.parents ?? []).includes(pasta.pastaId)) return jsonResponse({ erro: 'arquivo_nao_encontrado' }, 404)
      if (Number(f.size ?? 0) > DOCUMENTO_MAX_BYTES) return jsonResponse({ erro: 'arquivo_grande_demais' }, 413)
      const r = await fetch(`${DRIVE}/${pedido.arquivoId}?alt=media&supportsAllDrives=true`, { headers: auth })
      if (!r.ok) return jsonResponse({ erro: 'drive_indisponivel' }, 502)
      const bytes = new Uint8Array(await r.arrayBuffer())
      return jsonResponse({ nome: f.name ?? 'documento', tipo: f.mimeType ?? 'application/octet-stream', base64: bytesParaBase64(bytes) })
    }

    // anexar
    const { arquivo } = pedido
    const enviado = await driveUploadBytes(pasta.token, arquivo.nome, pasta.pastaId, arquivo.bytes, arquivo.mime, false)
    const avisos: string[] = []
    try {
      const conta = await contaKommo()
      const nota = conta
        ? await postarNotas(conta, pedido.leadId, [notaDoDocumento(arquivo.nome)], { dePessoa: true, autor: `${pedido.enviadoPor} (Portal do Parceiro)` })
        : null
      if (!nota?.ok) avisos.push('nota_nao_gravada')
    } catch (e) {
      console.error('portal-documentos: falha na nota', pedido.leadId, nomeDoErro(e))
      avisos.push('nota_nao_gravada')
    }
    return jsonResponse({ arquivo_id: enviado.id, avisos })
  } catch (e) {
    console.error('portal-documentos: falha no Drive', pedido.acao, pedido.leadId, nomeDoErro(e))
    return jsonResponse({ erro: 'drive_indisponivel' }, 502)
  }
})
