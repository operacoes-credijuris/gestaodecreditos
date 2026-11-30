/**
 * O CRÉDITO QUE CHEGA DO PORTAL DO PARCEIRO (portal-criar-credito): o que é
 * aceito, para que funil vai, como o card e a nota saem, e o segredo do serviço.
 * Sem rede: o index.ts da função só faz as chamadas ao Kommo.
 */
import { describe, expect, it } from 'vitest'
import { FUNIL_RPV } from '@/lib/kommo'
import { FUNIL_PRECATORIO_INTERNO } from '../../../supabase/functions/_shared/trilhasDoPrecatorio.ts'
import {
  bytesParaBase64,
  documentoDaLista,
  lerPedidoDeDocumentos,
  notaDoDocumento,
  tipoDoDocumento,
  corpoDoCard,
  FUNIL_RPV_DO_PORTAL,
  lerCredito,
  OFICIO_MAX_BYTES,
  segredoConfere,
  textoDaNota,
  tituloDoCard,
} from '../../../supabase/functions/_shared/portalDoParceiro.ts'

const PDF = Buffer.from('%PDF-1.4\n% ofício de teste\n').toString('base64')

const corpo = (mudar: Record<string, unknown> = {}) => ({
  originador_chave: 'alfa-advocacia',
  escritorio_nome: 'Alfa Advocacia',
  tipo: 'RPV',
  natureza: 'principal',
  cedente_nome: '  Maria   da Silva ',
  cedente_documento: '529.982.247-25',
  numero_processo: '0000001-00.2025.4.06.3800',
  ente_devedor: 'União',
  valor_face: 96_400,
  enviado_por: 'parceiro@alfa.example',
  oficio: { nome: 'oficio.pdf', base64: PDF },
  ...mudar,
})

const credito = (mudar: Record<string, unknown> = {}) => {
  const lido = lerCredito(corpo(mudar))
  if (!lido.ok) throw new Error(`recusado: ${lido.campos.join(', ')}`)
  return lido.credito
}

describe('lerCredito', () => {
  it('aceita o crédito completo, com os espaços arrumados e o documento só em dígitos', () => {
    const c = credito()
    expect(c.cedenteNome).toBe('Maria da Silva')
    expect(c.cedenteDocumento).toBe('52998224725')
    expect(new TextDecoder().decode(c.oficio.bytes)).toMatch(/^%PDF-/)
  })

  it('aceita CNPJ', () => {
    expect(credito({ cedente_documento: '11.222.333/0001-81' }).cedenteDocumento).toBe('11222333000181')
  })

  it.each([
    ['originador_chave', { originador_chave: 'Alfa Advocacia' }],
    ['tipo', { tipo: 'Honorário' }],
    ['natureza', { natureza: 'sucumbenciais' }],
    ['cedente_nome', { cedente_nome: '   ' }],
    ['cedente_documento', { cedente_documento: '529.982.247-24' }],
    ['numero_processo', { numero_processo: '00000010020254063800' }],
    ['ente_devedor', { ente_devedor: '' }],
    ['valor_face', { valor_face: 19_999.99 }],
    ['valor_face', { valor_face: '96400' }],
    ['enviado_por', { enviado_por: undefined }],
    ['oficio', { oficio: { nome: 'oficio.pdf', base64: Buffer.from('não é pdf').toString('base64') } }],
    ['oficio', { oficio: { nome: 'oficio.pdf', base64: '%%%' } }],
    ['oficio', { oficio: undefined }],
  ])('recusa %s inválido', (campo, mudar) => {
    const lido = lerCredito(corpo(mudar))
    expect(lido.ok).toBe(false)
    if (!lido.ok) expect(lido.campos).toEqual([campo])
  })

  it('recusa o ofício acima de 10 MB sem decodificar', () => {
    const grande = 'A'.repeat(Math.ceil(OFICIO_MAX_BYTES / 3) * 4 + 4)
    const lido = lerCredito(corpo({ oficio: { nome: 'oficio.pdf', base64: grande } }))
    expect(lido.ok).toBe(false)
  })

  it('corpo vazio lista todos os campos, sem ecoar valor nenhum', () => {
    const lido = lerCredito(null)
    expect(lido.ok).toBe(false)
    if (!lido.ok) expect(lido.campos).toHaveLength(11)
  })
})

describe('o card', () => {
  it('o funil de RPV do portal é o mesmo da plataforma', () => {
    expect(FUNIL_RPV_DO_PORTAL).toBe(FUNIL_RPV)
  })

  it('RPV vai ao funil de RPV; precatório nasce no Interno', () => {
    expect(corpoDoCard(credito(), null)[0].pipeline_id).toBe(FUNIL_RPV)
    expect(corpoDoCard(credito({ tipo: 'Precatório' }), null)[0].pipeline_id).toBe(FUNIL_PRECATORIO_INTERNO)
  })

  it('título no padrão dos cards de hoje, face no preço, etiqueta do portal', () => {
    const [card] = corpoDoCard(credito(), null)
    expect(card.name).toBe('Alfa Advocacia - Maria da Silva')
    expect(tituloDoCard(credito())).toBe(card.name)
    expect(card.price).toBe(96_400)
    expect(card._embedded.tags).toEqual([{ name: 'Portal do Parceiro' }])
    expect(card).not.toHaveProperty('custom_fields_values')
  })

  it('com o campo na conta, a chave do escritório vai nele', () => {
    const [card] = corpoDoCard(credito(), 4242)
    expect(card.custom_fields_values).toEqual([{ field_id: 4242, values: [{ value: 'alfa-advocacia' }] }])
  })

  it('a nota leva os dados formatados e a natureza quando é honorário', () => {
    const nota = textoDaNota(credito({ tipo: 'Precatório', natureza: 'honorarios' }))
    expect(nota).toContain('Tipo: Precatório (honorários)')
    expect(nota).toContain('CPF/CNPJ: 529.982.247-25')
    expect(nota).toContain('Processo: 0000001-00.2025.4.06.3800')
    expect(nota).toMatch(/Valor de face informado: R\$\s96\.400,00/)
  })
})

describe('segredoConfere', () => {
  it('só o segredo certo passa; sem segredo no ambiente, nada passa', async () => {
    expect(await segredoConfere('s3gr3do', 's3gr3do')).toBe(true)
    expect(await segredoConfere('s3gr3dO', 's3gr3do')).toBe(false)
    expect(await segredoConfere(null, 's3gr3do')).toBe(false)
    expect(await segredoConfere('', '')).toBe(false)
    expect(await segredoConfere('qualquer', undefined)).toBe(false)
  })
})

describe('documentos do parceiro', () => {
  const b64 = (bytes: number[] | string) => Buffer.from(typeof bytes === 'string' ? bytes : Uint8Array.from(bytes)).toString('base64')
  const anexar = (arquivo: unknown, mudar: Record<string, unknown> = {}) =>
    lerPedidoDeDocumentos({ acao: 'anexar', kommo_lead_id: 15269795, enviado_por: 'parceiro@alfa.example', arquivo, ...mudar })

  it('lista e baixa com o id do card e do arquivo', () => {
    expect(lerPedidoDeDocumentos({ acao: 'listar', kommo_lead_id: 15269795 })).toEqual({ ok: true, pedido: { acao: 'listar', leadId: 15269795 } })
    expect(lerPedidoDeDocumentos({ acao: 'baixar', kommo_lead_id: 15269795, arquivo_id: '1AbC_def-GhIjKlMn' })).toEqual({
      ok: true,
      pedido: { acao: 'baixar', leadId: 15269795, arquivoId: '1AbC_def-GhIjKlMn' },
    })
  })

  it.each([
    [{ acao: 'listar', kommo_lead_id: '15269795' }, ['kommo_lead_id']],
    [{ acao: 'baixar', kommo_lead_id: 1, arquivo_id: "x' or '1'='1" }, ['arquivo_id']],
    [{ acao: 'apagar', kommo_lead_id: 1 }, ['acao']],
  ])('recusa %j', (corpo, campos) => {
    expect(lerPedidoDeDocumentos(corpo)).toEqual({ ok: false, campos })
  })

  it('o tipo vem do conteúdo: PDF, JPEG e PNG passam; o resto não', () => {
    expect(tipoDoDocumento(Buffer.from('%PDF-1.7'))).toBe('application/pdf')
    expect(tipoDoDocumento(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0]))).toBe('image/jpeg')
    expect(tipoDoDocumento(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]))).toBe('image/png')
    expect(tipoDoDocumento(Buffer.from('PK\x03\x04 docx'))).toBeNull()
  })

  it('anexar: nome arrumado, tipo pelo conteúdo; executável com nome de PDF é recusado', () => {
    const lido = anexar({ nome: 'RG / frente.pdf', base64: b64('%PDF-1.4 rg') })
    expect(lido.ok && lido.pedido.acao === 'anexar' && [lido.pedido.arquivo.nome, lido.pedido.arquivo.mime]).toEqual(['RG - frente.pdf', 'application/pdf'])
    expect(anexar({ nome: 'rg.pdf', base64: b64('MZ\x90\x00 executavel') })).toEqual({ ok: false, campos: ['arquivo'] })
    expect(anexar({ nome: 'rg.pdf', base64: b64('%PDF-1.4') }, { enviado_por: ' ' })).toEqual({ ok: false, campos: ['enviado_por'] })
  })

  it('a lista não leva link do Drive; base64 volta igual', () => {
    expect(documentoDaLista({ id: 'f1', name: 'RG.pdf', size: '1234', createdTime: '2026-11-30T12:00:00Z', mimeType: 'application/pdf' })).toEqual({
      id: 'f1',
      nome: 'RG.pdf',
      tamanho: 1234,
      criado_em: '2026-11-30T12:00:00Z',
      tipo: 'application/pdf',
    })
    const grande = Uint8Array.from({ length: 100_000 }, (_, i) => i % 256)
    expect(Buffer.from(bytesParaBase64(grande), 'base64')).toEqual(Buffer.from(grande))
    expect(notaDoDocumento('RG.pdf')).toContain('RG.pdf')
  })
})
