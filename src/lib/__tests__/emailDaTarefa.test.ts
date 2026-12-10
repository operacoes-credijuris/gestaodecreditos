import { describe, expect, it } from 'vitest'
import {
  ASSINATURA_PADRAO,
  ESQUEMA_DO_EMAIL,
  SISTEMA_DO_EMAIL,
  acharContato,
  alternarMarca,
  htmlDoCorpo,
  temMarcas,
  textoSemMarcas,
  assinaturaIncompleta,
  comAssinatura,
  conferirEnvio,
  enderecosDoCampo,
  escolherEmail,
  lerEmailRedigido,
  mensagensDoPedido,
  montarDossieDoEmail,
  orgaoDoJuizo,
  rotuloDoJuizo,
  semAssinatura,
} from '../../../supabase/functions/_shared/emailDaTarefa.ts'

// Dados fictícios.
const contatos = [
  { orgao: 'Belo Horizonte / 11ª Vara Federal', tipo: 'julgador', serventia_email: 'sec11@exemplo.jus.br', gabinete_email: 'gab11@exemplo.jus.br' },
  { orgao: 'Contagem / 2ª Vara da Fazenda Pública', tipo: 'julgador', serventia_email: '', gabinete_email: 'gab2@exemplo.jus.br' },
  { orgao: 'Belo Horizonte / 11ª Vara Federal', tipo: 'auxiliar', serventia_email: 'contadoria@exemplo.jus.br', gabinete_email: null },
]

describe('órgão e contato', () => {
  it('monta o identificador e o rótulo do órgão como a aba Contatos', () => {
    expect(orgaoDoJuizo('Belo Horizonte', '11ª Vara Federal')).toBe('Belo Horizonte / 11ª Vara Federal')
    expect(rotuloDoJuizo('Belo Horizonte', '11ª Vara Federal')).toBe('11ª Vara Federal de Belo Horizonte')
    expect(orgaoDoJuizo('', 'Vara Única')).toBe('Vara Única')
  })

  it('acha o contato pelo nome exato e, na falta, pelo nome normalizado', () => {
    expect(acharContato(contatos, 'Belo Horizonte', '11ª Vara Federal')?.serventia_email).toBe('sec11@exemplo.jus.br')
    expect(acharContato(contatos, 'belo horizonte ', '11a vara federal')?.gabinete_email).toBe('gab11@exemplo.jus.br')
    expect(acharContato(contatos, 'Contagem', '2ª Vara da Fazenda Publica')?.gabinete_email).toBe('gab2@exemplo.jus.br')
    expect(acharContato(contatos, 'Betim', '1ª Vara Cível')).toBeNull()
    expect(acharContato(contatos, null, null)).toBeNull()
  })

  it('nunca casa contato de órgão auxiliar com o juízo', () => {
    const soAuxiliar = [contatos[2]]
    expect(acharContato(soAuxiliar, 'Belo Horizonte', '11ª Vara Federal')).toBeNull()
  })

  it('usa o e-mail do destino pedido e, se não houver, o do outro, avisando', () => {
    expect(escolherEmail(contatos[0], 'gabinete')).toEqual({ para: 'gab11@exemplo.jus.br', destino: 'gabinete', trocado: false })
    expect(escolherEmail(contatos[1], 'serventia')).toEqual({ para: 'gab2@exemplo.jus.br', destino: 'gabinete', trocado: true })
    expect(escolherEmail(null, 'serventia')).toEqual({ para: '', destino: 'serventia', trocado: false })
  })

  it('separa os endereços do campo Para', () => {
    expect(enderecosDoCampo('a@x.com; b@y.com,c@z.com  ')).toEqual(['a@x.com', 'b@y.com', 'c@z.com'])
    expect(enderecosDoCampo('')).toEqual([])
  })
})

describe('dossiê', () => {
  const tarefa = { tipo: 'E-mail', notes: 'Cobrar expedição do ofício requisitório', processo: '0001234-56.2019.4.01.3800' }
  const credito = {
    numero_cnj: '0001234-56.2019.4.01.3800',
    tribunal: 'TRF6',
    comarca: 'Belo Horizonte',
    vara: '11ª Vara Federal',
    cedente: 'Maria Exemplo',
    cessionario: 'Fundo Exemplo',
    entidade_devedora: 'União Federal',
  }

  it('leva tarefa, órgão, partes e andamentos em ordem cronológica, com o mais recente marcado', () => {
    const d = montarDossieDoEmail({
      tarefa,
      credito,
      andamentos: [
        { data: '2026-11-10', conteudo: 'Conclusos para despacho' },
        { data: '2026-08-01', conteudo: 'Determinada a expedição de ofício' },
      ],
      totalAndamentos: 2,
      hoje: '07/12/2026',
    })
    expect(d).toContain('Cobrar expedição do ofício requisitório')
    expect(d).toContain('Órgão julgador: 11ª Vara Federal de Belo Horizonte')
    expect(d).toContain('Maria Exemplo')
    expect(d).toContain('União Federal')
    expect(d.indexOf('2026-08-01')).toBeLessThan(d.indexOf('2026-11-10'))
    expect(d).toContain('>>> ANDAMENTO MAIS RECENTE (2026-11-10): Conclusos para despacho')
  })

  it('sem crédito cadastrado, usa o número da tarefa e manda deixar lacuna', () => {
    const d = montarDossieDoEmail({ tarefa, credito: null, andamentos: [], totalAndamentos: 0, hoje: '07/12/2026' })
    expect(d).toContain('Número: 0001234-56.2019.4.01.3800')
    expect(d).toContain('NÃO está cadastrado')
    expect(d).toContain('Nenhum andamento')
  })
})

describe('pedido ao modelo', () => {
  it('o esquema exige todos os campos e o prompt manda não assinar nem inventar', () => {
    expect([...ESQUEMA_DO_EMAIL.required].sort()).toEqual(Object.keys(ESQUEMA_DO_EMAIL.properties).sort())
    expect(ESQUEMA_DO_EMAIL.additionalProperties).toBe(false)
    expect(SISTEMA_DO_EMAIL).toMatch(/NÃO escreva nome, OAB nem assinatura/)
    expect(SISTEMA_DO_EMAIL).toMatch(/NUNCA invente/)
  })

  it('confere a saída do modelo', () => {
    expect(lerEmailRedigido({ destino: 'gabinete', motivo_destino: 'x', assunto: ' A  B ', corpo: 'C', resposta: 'ok' }))
      .toEqual({ destino: 'gabinete', motivo_destino: 'x', assunto: 'A B', corpo: 'C', resposta: 'ok' })
    expect(lerEmailRedigido({ destino: 'outro', assunto: 'A', corpo: 'C' })?.destino).toBe('serventia')
    expect(lerEmailRedigido({ assunto: '', corpo: 'C' })).toBeNull()
    expect(lerEmailRedigido(null)).toBeNull()
  })

  it('sem conversa, é um pedido só: o dossiê', () => {
    const m = mensagensDoPedido({ dossie: 'DOSSIÊ', conversa: [], assinatura: ASSINATURA_PADRAO })
    expect(m).toHaveLength(1)
    expect(m[0].role).toBe('user')
    expect(m[0].content).toContain('DOSSIÊ')
  })

  it('a conversa alterna papéis, devolve os rascunhos da IA sem a assinatura e termina no pedido do usuário', () => {
    const corpo1 = comAssinatura('Prezados,\n\nPedimos X.\n\nAtenciosamente,', ASSINATURA_PADRAO)
    const m = mensagensDoPedido({
      dossie: 'DOSSIÊ',
      conversa: [
        { papel: 'ia', texto: 'Redigi o pedido.', rascunho: { destino: 'serventia', assunto: 'Processo 1 — X', corpo: corpo1 } },
        { papel: 'usuario', texto: 'Mencione a petição de 10/11.' },
      ],
      atual: { assunto: 'Processo 1 — X', corpo: corpo1 },
      assinatura: ASSINATURA_PADRAO,
    })
    expect(m.map((x) => x.role)).toEqual(['user', 'assistant', 'user'])
    expect(m[1].content).not.toContain('OAB')
    expect(JSON.parse(m[1].content).corpo).toBe('Prezados,\n\nPedimos X.\n\nAtenciosamente,')
    expect(m[2].content).toBe('Mencione a petição de 10/11.')
  })

  it('quando a pessoa editou o rascunho, o último pedido leva a versão dela', () => {
    const m = mensagensDoPedido({
      dossie: 'DOSSIÊ',
      conversa: [
        { papel: 'ia', texto: 'ok', rascunho: { destino: 'serventia', assunto: 'A', corpo: 'Corpo original' } },
        { papel: 'usuario', texto: 'Deixe mais curto.' },
      ],
      atual: { assunto: 'A', corpo: 'Corpo que eu mudei' },
      assinatura: ASSINATURA_PADRAO,
    })
    expect(m[m.length - 1].content).toContain('Editei o rascunho à mão')
    expect(m[m.length - 1].content).toContain('Corpo que eu mudei')
    expect(m[m.length - 1].content).toContain('Deixe mais curto.')
  })

  it('conversa terminada pela IA (regerar) pede outra versão', () => {
    const m = mensagensDoPedido({
      dossie: 'D',
      conversa: [{ papel: 'ia', texto: 'ok', rascunho: { destino: 'gabinete', assunto: 'A', corpo: 'B' } }],
      assinatura: ASSINATURA_PADRAO,
    })
    expect(m.map((x) => x.role)).toEqual(['user', 'assistant', 'user'])
    expect(m[2].content).toMatch(/outra versão/)
  })
})

describe('assinatura e conferência do envio', () => {
  it('cola a assinatura uma vez só, mesmo que o modelo a tenha escrito', () => {
    const a = 'Fulano de Tal\nAdvogado - OAB/MG n° 123'
    expect(comAssinatura('Texto.\n\nAtenciosamente,', a)).toBe(`Texto.\n\nAtenciosamente,\n\n${a}`)
    expect(comAssinatura(`Texto.\n\nAtenciosamente,\n\n${a}\n`, a)).toBe(`Texto.\n\nAtenciosamente,\n\n${a}`)
    expect(semAssinatura(`Texto.\n\n${a}`, a)).toBe('Texto.')
  })

  it('reconhece a assinatura ainda em branco', () => {
    expect(assinaturaIncompleta(ASSINATURA_PADRAO)).toBe(true)
    expect(assinaturaIncompleta('Advogado - OAB/MG n° 123.456')).toBe(false)
  })

  it('recusa destinatário ausente ou inválido e avisa lacunas', () => {
    const corpo = comAssinatura('Pedimos a juntada da petição de [data].\n\nAtenciosamente,', ASSINATURA_PADRAO)
    const r = conferirEnvio({ para: '', assunto: 'A', corpo, assinatura: ASSINATURA_PADRAO })
    expect(r.erros).toContain('Informe o destinatário.')
    expect(r.avisos.join(' ')).toContain('[data]')
    expect(r.avisos.join(' ')).not.toContain('[UF]')
    expect(r.avisos.join(' ')).toMatch(/assinatura ainda está incompleta/)
    expect(conferirEnvio({ para: 'sec@exemplo', assunto: 'A', corpo: 'B' }).erros[0]).toMatch(/inválido/)
    expect(conferirEnvio({ para: 'sec@exemplo.jus.br', assunto: 'A', corpo: 'B' })).toEqual({ erros: [], avisos: [] })
  })
})

describe('negrito e itálico', () => {
  it('vira HTML com parágrafos, quebras, <strong> e <em>, escapando o resto', () => {
    const h = htmlDoCorpo('Prezados,\n\nSolicito **com urgência** a *expedição* do ofício <ref>.\nAtenciosamente')
    expect(h).toContain('<p style="margin:0 0 12px">Prezados,</p>')
    expect(h).toContain('<strong>com urgência</strong>')
    expect(h).toContain('a <em>expedição</em> do')
    expect(h).toContain('&lt;ref&gt;.<br>Atenciosamente')
  })

  it('não confunde asterisco solto, multiplicação ou lista com itálico', () => {
    expect(textoSemMarcas('valor * 2 e 3*4')).toBe('valor * 2 e 3*4')
    expect(htmlDoCorpo('* item')).not.toContain('<em>')
    expect(temMarcas('nada aqui')).toBe(false)
  })

  it('o texto puro sai sem as marcas', () => {
    expect(textoSemMarcas('**Processo** n. *1234* e ***ambos***')).toBe('Processo n. 1234 e ambos')
    expect(temMarcas('**x**')).toBe(true)
    expect(htmlDoCorpo('***Urgente***')).toContain('<strong><em>Urgente</em></strong>')
  })

  it('o botão põe e tira a marca em volta da seleção', () => {
    const t = 'pedir o ofício hoje'
    const n = alternarMarca(t, 6, 14, '**')
    expect(n.texto).toBe('pedir **o ofício** hoje')
    expect(n.texto.slice(n.inicio, n.fim)).toBe('o ofício')
    const volta = alternarMarca(n.texto, n.inicio, n.fim, '**')
    expect(volta).toEqual({ texto: t, inicio: 6, fim: 14 })
  })

  it('itálico dentro de negrito e espaços nas pontas da seleção', () => {
    const n = alternarMarca('**ofício**', 2, 8, '*')
    expect(n.texto).toBe('***ofício***')
    expect(alternarMarca(n.texto, n.inicio, n.fim, '*').texto).toBe('**ofício**')
    expect(alternarMarca('a b c', 1, 4, '**').texto).toBe('a **b** c')
    // Sem seleção: o par e o cursor no meio.
    expect(alternarMarca('ab', 1, 1, '*')).toEqual({ texto: 'a**b', inicio: 2, fim: 2 })
  })
})

describe('Cc e Cco', () => {
  it('confere os endereços de cópia', () => {
    const ok = conferirEnvio({ para: 'sec@exemplo.jus.br', cc: 'a@exemplo.com; b@exemplo.com', cco: '', assunto: 'A', corpo: 'B' })
    expect(ok.erros).toEqual([])
    const ruim = conferirEnvio({ para: 'sec@exemplo.jus.br', cc: '', cco: 'fulano@', assunto: 'A', corpo: 'B' })
    expect(ruim.erros).toEqual(['E-mail inválido em Cco: fulano@.'])
  })
})
