// portal-criar-credito — o parceiro sobe um crédito pelo Portal do Parceiro e o
// card nasce no funil, sem ninguém redigitar.
//
// QUEM CHAMA É O SERVIDOR DO PORTAL, nunca o navegador: autorização pelo
// cabeçalho `x-portal-secret`, comparado em tempo constante ao segredo
// PORTAL_SERVICE_SECRET (sem ele no ambiente, tudo é recusado). Por isso
// verify_jwt = false no config.toml.
//
// USO (POST, JSON): { originador_chave, escritorio_nome, tipo, natureza,
//   cedente_nome, cedente_documento, numero_processo, ente_devedor, valor_face,
//   enviado_por, oficio: { nome, base64 } }  →  { kommo_lead_id, avisos }
//
// A ORDEM IMPORTA. O card é criado primeiro; nota e ofício vêm depois. Se um dos
// dois falhar, a resposta ainda é 200 com o id e um aviso: o card existe, e
// repetir a chamada criaria um segundo. A equipe completa à mão o que faltou.
//
// O corpo tem CPF/CNPJ: nada dele vai para log nem para a resposta de erro, só
// os nomes dos campos recusados.
//
// As regras (validação, funil, título, nota) estão em _shared/portalDoParceiro.ts,
// com testes em src/lib/__tests__/portalDoParceiro.test.ts.

import { jsonResponse } from '../_shared/cors.ts'
import { kommoFetch } from '../_shared/kommoFetch.ts'
import { contaKommo } from '../_shared/segredos.ts'
import { postarNotas } from '../_shared/anotarNoKommo.ts'
import { subirAoDriveDoKommo, urlDoDriveDaConta } from '../_shared/driveDoKommo.ts'
import {
  autorDaNota,
  CAMPO_ESCRITORIO,
  corpoDoCard,
  lerCredito,
  segredoConfere,
  textoDaNota,
} from '../_shared/portalDoParceiro.ts'

const nomeDoErro = (e: unknown) => (e instanceof Error ? e.name : 'erro')

/** O id do campo `portal_escritorio` na conta, ou null se ninguém o criou ainda. */
async function idDoCampoEscritorio(base: string, auth: Record<string, string>): Promise<number | null> {
  for (let pagina = 1; pagina <= 5; pagina++) {
    const r = await kommoFetch(`${base}/leads/custom_fields?limit=250&page=${pagina}`, { headers: auth })
    if (r.status === 204 || !r.ok) return null
    const corpo = (await r.json().catch(() => null)) as
      | { _embedded?: { custom_fields?: { id?: number; name?: string; code?: string }[] }; _links?: { next?: unknown } }
      | null
    const campo = (corpo?._embedded?.custom_fields ?? []).find((f) => f?.name === CAMPO_ESCRITORIO || f?.code === CAMPO_ESCRITORIO)
    if (campo?.id) return Number(campo.id)
    if (!corpo?._links?.next) return null
  }
  return null
}

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') return jsonResponse({ erro: 'metodo_nao_permitido' }, 405)
  if (!(await segredoConfere(req.headers.get('x-portal-secret'), Deno.env.get('PORTAL_SERVICE_SECRET')))) {
    return jsonResponse({ erro: 'nao_autorizado' }, 401)
  }

  const lido = lerCredito(await req.json().catch(() => null))
  if (!lido.ok) return jsonResponse({ erro: 'entrada_invalida', campos: lido.campos }, 422)
  const credito = lido.credito

  const conta = await contaKommo()
  if (!conta) return jsonResponse({ erro: 'kommo_nao_configurado' }, 503)
  const auth = { Authorization: `Bearer ${conta.token}` }
  const base = `https://${conta.subdominio}.kommo.com/api/v4`

  let leadId = 0
  try {
    const campoId = await idDoCampoEscritorio(base, auth)
    const r = await kommoFetch(`${base}/leads`, {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify(corpoDoCard(credito, campoId)),
    })
    if (!r.ok) {
      console.error('portal-criar-credito: o Kommo recusou o card', r.status)
      return jsonResponse({ erro: 'kommo_recusou', status: r.status }, 502)
    }
    const corpo = (await r.json().catch(() => null)) as { _embedded?: { leads?: { id?: number }[] } } | null
    leadId = Number(corpo?._embedded?.leads?.[0]?.id)
    if (!Number.isFinite(leadId) || leadId <= 0) return jsonResponse({ erro: 'kommo_sem_id' }, 502)
  } catch (e) {
    console.error('portal-criar-credito: falha ao criar o card', nomeDoErro(e))
    return jsonResponse({ erro: 'kommo_indisponivel' }, 502)
  }

  // Daqui em diante o card existe: falha vira aviso, nunca erro
  const avisos: string[] = []
  try {
    const nota = await postarNotas(conta, leadId, [textoDaNota(credito)], { dePessoa: true, autor: autorDaNota(credito) })
    if (!nota.ok) avisos.push('nota_nao_gravada')
  } catch (e) {
    console.error('portal-criar-credito: falha na nota', leadId, nomeDoErro(e))
    avisos.push('nota_nao_gravada')
  }
  try {
    const drive = await urlDoDriveDaConta(base, auth)
    const uuid = await subirAoDriveDoKommo({ drive, auth, nome: credito.oficio.nome, bytes: credito.oficio.bytes, mime: 'application/pdf' })
    const r = await kommoFetch(
      `${base}/leads/${leadId}/files`,
      { method: 'PUT', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify([{ file_uuid: uuid }]) },
      { idempotente: true /* vincular o mesmo arquivo de novo não duplica */ },
    )
    if (!r.ok) avisos.push('oficio_nao_anexado')
  } catch (e) {
    console.error('portal-criar-credito: falha no ofício', leadId, nomeDoErro(e))
    avisos.push('oficio_nao_anexado')
  }

  return jsonResponse({ kommo_lead_id: leadId, avisos })
})
