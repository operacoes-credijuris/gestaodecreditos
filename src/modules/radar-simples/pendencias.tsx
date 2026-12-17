// O QUE FALTA PARA UMA ANÁLISE MAIS CERTEIRA (17/12/2026, pedido da operação).
//
// A data do Radar é uma estimativa. Esta parte diz, com base no que foi
// enviado, quais dados ainda deixariam a resposta mais técnica: por que cada um
// importa, como conseguir e, quando cabe, o texto pronto para pedir ao tribunal.

import { useState } from 'react'
import { ClipboardCopy } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { Badge } from '@/components/ui/Badge'
import { copiarTexto } from '@/lib/copiar'
import { cn } from '@/lib/cn'
import { data, type PrevisaoPrecatorio } from './calculo'

export type Prioridade = 'alta' | 'media' | 'baixa'

export interface Pendencia {
  id: string
  prioridade: Prioridade
  titulo: string
  porque: string
  como: string[]
  textoPronto?: string
}

export interface EntradaDasPendencias {
  consulta: 'precatorio' | 'loa'
  ente: string
  /** Data das listas e o dia de hoje (aaaa-mm-dd). */
  dataReferencia: string
  hoje: string
  temRcl: boolean
  exercicioDoRreo: number | null
  /** Listas com precatórios lidos. */
  listas: { tribunal: string; manual: boolean }[]
  /** Lista lançada à mão em que o valor à frente do precatório foi estimado pela posição. */
  aFrenteEstimado: boolean
  precatorio: PrevisaoPrecatorio | null
  /** O orçamento consultado (o do precatório ou o digitado). */
  loa: number | null
  mesInformado: boolean
  pagamentoInformado: boolean
  /** Algum tribunal com orçamentos atrasados. */
  atrasado: boolean
  /** A busca automática no SICONFI já foi feita. */
  dadosPublicos?: boolean
  /** A linha contábil usada é a de todas as sentenças judiciais (inclui RPVs). */
  linhaComRpv?: boolean
  /** A busca trouxe a dotação da lei orçamentária do ano do orçamento consultado. */
  dotacaoDoAno?: boolean
}

const diasEntre = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000)

export function montarPendencias(e: EntradaDasPendencias): Pendencia[] {
  const anoRef = Number(e.dataReferencia.slice(0, 4))
  const ente = e.ente.trim() || 'ente devedor'
  const pr = e.precatorio
  const tribunal = pr?.fila.tribunal ?? e.listas[0]?.tribunal ?? 'tribunal'
  const lista: Pendencia[] = []

  /* Busca automática */
  if (!e.dadosPublicos) {
    lista.push({
      id: 'busca',
      prioridade: 'alta',
      titulo: 'Buscar os dados públicos do ente (SICONFI)',
      porque:
        'A busca traz sozinha a RCL dos últimos 5 anos, a dívida e os precatórios declarados, o serviço da dívida, os pagamentos de precatórios mês a mês dos últimos 3 anos, a dotação da lei orçamentária e a ficha EC 136 dos fundos. Com o histórico, a nota ganha o calendário real do ente e o ritmo de pagamento.',
      como: ['No passo 1, com o ente digitado, clique em "Buscar dados públicos do ente".'],
    })
  }

  /* RREO */
  if (!e.temRcl) {
    lista.push({
      id: 'rreo',
      prioridade: 'alta',
      titulo: 'RCL do ano anterior (RREO do 6º bimestre)',
      porque: 'Sem a RCL não há teto da EC 136: o Radar supõe que o ente paga tudo o que vence, o que pode adiantar a data de um ente atrasado.',
      como: [
        'Use a busca automática do passo 1, que preenche a RCL.',
        'Se a busca não achar, siga o caminho do SICONFI no passo 2 e suba o PDF do RREO do 6º bimestre do ano anterior.',
      ],
    })
  } else if (e.exercicioDoRreo && e.exercicioDoRreo !== anoRef - 1) {
    lista.push({
      id: 'rreo-ano',
      prioridade: 'alta',
      titulo: `RREO do exercício de ${anoRef - 1}`,
      porque: `O RREO enviado é de ${e.exercicioDoRreo}. O teto da EC 136 usa a RCL do ano anterior ao da consulta.`,
      como: [`No SICONFI, escolha o exercício ${anoRef - 1} e baixe o RREO do 6º bimestre.`],
    })
  }

  /* Valor à frente estimado */
  if (e.aFrenteEstimado && pr) {
    lista.push({
      id: 'a-frente',
      prioridade: 'alta',
      titulo: 'Valor exato à frente do precatório',
      porque: `Na lista lançada à mão, o valor à frente foi estimado pela posição (${pr.posicaoNaLoa}ª). Se os precatórios à frente forem maiores ou menores que a média, a data muda.`,
      como: [
        `No painel do tribunal, filtre o orçamento de ${pr.loa ?? '—'} e some os valores das posições 1 a ${Math.max(1, pr.posicaoNaLoa - 1)}.`,
        'Digite a soma no campo "Valor à frente dele no orçamento".',
      ],
    })
  }

  /* Plano de pagamento de ente atrasado */
  if (e.atrasado && !e.pagamentoInformado) {
    lista.push({
      id: 'repasses',
      prioridade: 'alta',
      titulo: 'Quanto o ente repassou ao tribunal no último ano',
      porque: 'O ente está atrasado, e o Radar supõe que ele paga o teto da EC 136. Se ele repassar menos, a data fica mais longe; se o tribunal tiver um plano de pagamento homologado, ele diz o valor certo.',
      como: [
        'No site do TJ, procure Precatórios → Regime especial (ou Repasses / Planos de pagamento) e o extrato do ente.',
        'Ou peça à Coordenadoria de Precatórios (texto pronto no item do balcão virtual).',
        'Digite o total dos últimos 12 meses em "Quanto o ente paga por ano".',
      ],
    })
  }

  /* Linha contábil com RPVs */
  if (e.dadosPublicos && e.linhaComRpv) {
    lista.push({
      id: 'linha',
      prioridade: 'media',
      titulo: 'Confirmar em que linha contábil o ente paga os precatórios',
      porque:
        'O ente não usa as linhas mais comuns de precatórios (Encargos Especiais ou Ação Judiciária), e o Radar somou todas as sentenças judiciais, que incluem RPVs. O ritmo real dos precatórios é menor que o mostrado.',
      como: [
        'No portal da transparência do ente, filtre as despesas pagas em Sentenças Judiciais (elemento 91) e veja a ação ou a unidade dos precatórios.',
        'Depois, escolha essa linha em "Linha contábil dos precatórios", no quadro de dados públicos.',
      ],
    })
  }

  /* Calendário de pagamento */
  if (!e.mesInformado) {
    lista.push({
      id: 'calendario',
      prioridade: 'alta',
      titulo: 'Em que mês o ente começa a pagar o orçamento do ano',
      porque: 'O Radar está supondo janeiro. Há entes que só começam no meio do ano (o Estado do Pará começa em junho), e isso muda a data em vários meses.',
      como: [
        'Lista de precatórios pagos do tribunal, com a data do pagamento: mostra em que meses o ente pagou no último ano.',
        'Portal da transparência do ente: despesas pagas em Sentenças Judiciais (elemento 91), mês a mês.',
        'Ou pergunte à Coordenadoria de Precatórios (texto pronto no item do balcão virtual).',
        'Depois, escolha o mês em "Mês em que o ente começa a pagar".',
      ],
    })
  }

  /* Balcão virtual */
  const perguntas = [
    `(1) em que meses de ${anoRef} o ente realizou os repasses referentes ao orçamento de ${anoRef};`,
    '(2) qual o prazo médio entre o repasse do ente e a transferência do valor ao credor;',
    `(3) se o ente está em dia com os repasses do orçamento de ${anoRef}`,
  ]
  if (e.atrasado) perguntas[2] += '; (4) o plano de pagamento homologado e o extrato dos repasses mensais dos últimos 12 meses'
  const referencia = pr ? ` Referência: precatório nº ${pr.item.numero}.` : ''
  lista.push({
    id: 'balcao',
    prioridade: 'alta',
    titulo: `Perguntar à Coordenadoria de Precatórios do ${tribunal} (balcão virtual)`,
    porque: 'O Radar calcula quando o dinheiro do ente chega ao precatório. O tempo até o credor receber depende do tribunal, e hoje é uma estimativa (1 a 3 meses). A resposta oficial troca essa estimativa por um dado.',
    como: [
      'Acesse o balcão virtual ou o e-mail da Coordenadoria de Precatórios do tribunal.',
      'Envie o texto abaixo e guarde a resposta junto da análise.',
    ],
    textoPronto: `Prezados, solicito, com base na Resolução CNJ nº 303/2019, as seguintes informações sobre os precatórios de responsabilidade do ente devedor ${ente}: ${perguntas.join(' ')}.${referencia} Agradeço a atenção.`,
  })

  /* Cópia dos autos */
  if (pr) {
    const faltaNaLista = !pr.item.apresentacao || !pr.item.natureza
    lista.push({
      id: 'autos',
      prioridade: faltaNaLista ? 'alta' : 'media',
      titulo: 'Cópia do precatório (ofício requisitório e autos)',
      porque: faltaNaLista
        ? 'A lista não traz a data de apresentação ou a natureza. As duas definem o orçamento e a ordem de pagamento.'
        : 'Confirma os dados da lista e mostra o que pode atrasar a liberação ao credor.',
      como: [
        `No PJe (2º grau) do ${tribunal}, consulte o precatório nº ${pr.item.numero}, ou peça a cópia ao advogado do credor.`,
        'Confira: natureza (alimentar ou comum) e data de apresentação; valor e data-base do cálculo; honorários destacados.',
        'Confira também: cessão, penhora ou habilitação de herdeiros anteriores. Não mudam quando o ente paga, mas podem atrasar a liberação.',
      ],
    })
  }

  /* Superpreferência */
  if (pr && !/comum/i.test(pr.item.natureza)) {
    lista.push({
      id: 'superpreferencia',
      prioridade: 'media',
      titulo: 'Superpreferência do credor (só sim ou não)',
      porque:
        'Em crédito alimentar, o credor com 60 anos ou mais, doença grave ou deficiência recebe antes, no começo do orçamento, até o triplo do limite da RPV (art. 100, § 2º). Na cessão, o cessionário não leva essa preferência (§ 13).',
      como: [
        'Pergunte ao credor ou ao advogado se ele tem, ou terá até o pagamento, 60 anos, doença grave ou deficiência.',
        'Não é preciso juntar laudo nem dado pessoal: basta saber se há pedido deferido.',
      ],
    })
  }

  /* Orçamento ainda aberto */
  if (e.loa && e.dataReferencia < `${e.loa - 1}-02-02`) {
    const comum = pr ? /comum/i.test(pr.item.natureza) : false
    lista.push({
      id: 'orcamento-aberto',
      prioridade: 'media',
      titulo: `O orçamento de ${e.loa} ainda recebe precatórios até 01/02/${e.loa - 1}`,
      porque: `Precatórios novos ainda entram no orçamento de ${e.loa}. Os que tiverem preferência maior (superpreferências${comum ? ' e, como este é comum, também os alimentares' : ''}) entram à frente na fila.`,
      como: [`Baixe a lista de novo depois de 01/02/${e.loa - 1} e refaça a consulta.`],
    })
  }

  /* Lista desatualizada */
  const idade = diasEntre(e.dataReferencia, e.hoje)
  if (idade > 30) {
    lista.push({
      id: 'lista-antiga',
      prioridade: 'media',
      titulo: 'Listas atualizadas',
      porque: `As listas são de ${data(e.dataReferencia)} (${idade} dias atrás). Pagamentos feitos e preferências novas mudam a fila.`,
      como: ['Baixe as listas de novo e troque os arquivos no passo 2.'],
    })
  }

  /* Outros tribunais */
  if (e.listas.length === 1) {
    lista.push({
      id: 'outros-tribunais',
      prioridade: e.atrasado ? 'alta' : 'media',
      titulo: 'Listas do TRT e do TRF contra o mesmo ente',
      porque: e.atrasado
        ? 'O teto da EC 136 é um só para todos os tribunais. Com o ente atrasado, os precatórios trabalhistas e federais dividem o dinheiro e podem adiar a data.'
        : 'O teto da EC 136 é um só para todos os tribunais. Com o ente em dia o efeito é pequeno, mas a soma completa deixa a defesa mais firme.',
      como: ['Siga "Onde achar as listas de precatórios", no passo 2, e adicione as listas.'],
    })
  }

  /* CAPAG */
  if (e.dadosPublicos) {
    lista.push({
      id: 'capag',
      prioridade: 'baixa',
      titulo: 'Nota CAPAG do Tesouro Nacional',
      porque: 'A nota de capacidade de pagamento (A a D) resume a saúde fiscal do ente e costuma ser pedida pelos fundos.',
      como: [
        'No Tesouro Transparente, abra o conjunto de dados "CAPAG Estados" ou "CAPAG Municípios" e baixe a planilha mais recente.',
        'Procure o ente pelo nome ou pelo código do IBGE e anote a nota no campo "Contexto do ente".',
      ],
    })
  }

  /* Dotação na LOA */
  if (e.loa && !e.dotacaoDoAno) {
    const publicada = anoRef >= e.loa
    lista.push({
      id: 'dotacao',
      prioridade: publicada ? 'media' : 'baixa',
      titulo: `Dotação para precatórios na lei orçamentária (LOA) de ${e.loa}`,
      porque: publicada
        ? `Se a LOA de ${e.loa} reserva para precatórios pelo menos o que vence no ano, fica provado que o ente orçou o pagamento.`
        : `A LOA de ${e.loa} sai em dezembro de ${e.loa - 1}. Quando sair, a dotação para precatórios mostra se o ente orçou o pagamento.`,
      como: [
        'Site da Secretaria de Fazenda ou de Planejamento do ente → LOA do ano → anexo da despesa.',
        'Procure Sentenças Judiciais (elemento 91) ou Precatórios, na função Encargos Especiais.',
      ],
    })
  }

  const ordem: Record<Prioridade, number> = { alta: 0, media: 1, baixa: 2 }
  return lista.sort((a, b) => ordem[a.prioridade] - ordem[b.prioridade])
}

export function pendenciasEmTexto(pendencias: Pendencia[]): string {
  return pendencias
    .map((p, k) =>
      [
        `${k + 1}. ${p.titulo} (prioridade ${p.prioridade === 'media' ? 'média' : p.prioridade})`,
        `Por que importa: ${p.porque}`,
        ...p.como.map((c) => `- ${c}`),
        ...(p.textoPronto ? [`Texto pronto: ${p.textoPronto}`] : []),
      ].join('\n'),
    )
    .join('\n\n')
}

const ROTULO: Record<Prioridade, string> = { alta: 'Prioridade alta', media: 'Prioridade média', baixa: 'Prioridade baixa' }

export function PainelDePendencias({ pendencias }: { pendencias: Pendencia[] }) {
  const [feitas, setFeitas] = useState<Set<string>>(() => new Set())
  const [aviso, setAviso] = useState('')
  const abertas = pendencias.filter((p) => !feitas.has(p.id))
  const prontas = pendencias.filter((p) => feitas.has(p.id))

  const marcar = (id: string, feita: boolean) =>
    setFeitas((s) => {
      const n = new Set(s)
      if (feita) n.add(id)
      else n.delete(id)
      return n
    })

  async function copiar(texto: string, oque: string) {
    const ok = await copiarTexto(texto)
    setAviso(ok ? `${oque} copiado.` : 'O navegador não deixou copiar. Selecione o texto e use Ctrl+C.')
  }

  return (
    <div className="space-y-s4">
      <div className="flex flex-wrap items-center justify-between gap-s3">
        <p className="text-corpo text-texto-2">
          {abertas.length
            ? `${abertas.length} ${abertas.length === 1 ? 'item deixaria' : 'itens deixariam'} a resposta mais certeira. Os de prioridade alta mudam mais a data.`
            : 'Tudo o que o Radar sabe pedir já foi feito.'}
        </p>
        {abertas.length > 0 && (
          <Button variant="secondary" size="sm" icon={<ClipboardCopy className="h-[14px] w-[14px]" />} onClick={() => copiar(pendenciasEmTexto(abertas), 'Lista')}>
            Copiar a lista
          </Button>
        )}
      </div>
      {aviso && <p className="text-xs text-texto-2">{aviso}</p>}

      {[...abertas, ...prontas].map((p) => {
        const feita = feitas.has(p.id)
        return (
          <div key={p.id} className={cn('space-y-s2 rounded-cartao border border-borda p-s4', feita && 'bg-superficie-2')}>
            <div className="flex flex-wrap items-start justify-between gap-s3">
              <div className="space-y-s1">
                <Badge tone={feita ? 'green' : p.prioridade === 'alta' ? 'yellow' : 'gray'}>{feita ? 'Feito' : ROTULO[p.prioridade]}</Badge>
                <div className={cn('text-corpo font-semibold text-texto', feita && 'text-texto-3 line-through')}>{p.titulo}</div>
              </div>
              <label className="flex items-center gap-s2 text-sm text-texto-2">
                <input type="checkbox" className="h-[16px] w-[16px] accent-marca" checked={feita} onChange={(ev) => marcar(p.id, ev.target.checked)} />
                Já fiz
              </label>
            </div>
            {!feita && (
              <>
                <p className="text-corpo text-texto-2">
                  <span className="font-medium text-texto">Por que importa: </span>
                  {p.porque}
                </p>
                <div className="text-corpo text-texto-2">
                  <span className="font-medium text-texto">Como conseguir:</span>
                  <ol className="mt-s1 list-decimal space-y-s1 pl-s5">
                    {p.como.map((c) => (
                      <li key={c}>{c}</li>
                    ))}
                  </ol>
                </div>
                {p.textoPronto && (
                  <div className="space-y-s2 rounded-campo bg-superficie-2 p-s3">
                    <div className="text-xs font-medium text-texto-3">Texto pronto</div>
                    <p className="text-corpo text-texto">{p.textoPronto}</p>
                    <Button variant="secondary" size="sm" icon={<ClipboardCopy className="h-[14px] w-[14px]" />} onClick={() => copiar(p.textoPronto ?? '', 'Texto')}>
                      Copiar o texto
                    </Button>
                  </div>
                )}
              </>
            )}
          </div>
        )
      })}
    </div>
  )
}
