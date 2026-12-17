// O QUE A BUSCA AUTOMÁTICA TROUXE DO SICONFI (17/12/2026): RCL, dívida,
// calendário de pagamentos, dotação e a ficha EC 136 dos fundos.

import { useState } from 'react'
import { AlertTriangle, CheckCircle2, ClipboardCopy } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { Field, Select } from '@/components/ui/Field'
import { copiarTexto } from '@/lib/copiar'
import { cn } from '@/lib/cn'
import { data, porcento, reais, reaisCurto } from './calculo'
import {
  opcoesDeLinha,
  rotuloDoEnte,
  type AnoDePagamentos,
  type DadosPublicos,
  type FichaEc136,
} from './dadosPublicos'

const INICIAIS = ['J', 'F', 'M', 'A', 'M', 'J', 'J', 'A', 'S', 'O', 'N', 'D']
const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro']

function Numero({ rotulo, valor, apoio }: { rotulo: string; valor: string; apoio?: string }) {
  return (
    <div className="rounded-campo border border-borda bg-superficie-2 px-s3 py-s2">
      <div className="text-xs text-texto-3">{rotulo}</div>
      <div className="text-corpo font-semibold text-texto">{valor}</div>
      {apoio && <div className="text-xs text-texto-3">{apoio}</div>}
    </div>
  )
}

function Calendario({ anos }: { anos: AnoDePagamentos[] }) {
  const maior = Math.max(1, ...anos.flatMap((a) => a.meses.map((v) => v ?? 0)))
  return (
    <div className="space-y-s3">
      {anos.map((a) => (
        <div key={a.ano} className="grid grid-cols-1 gap-s2 sm:grid-cols-[150px_1fr] sm:items-end">
          <div className="text-corpo">
            <div className="font-semibold text-texto">{a.ano}</div>
            <div className="text-xs text-texto-3">
              {reaisCurto(a.total)}
              {a.completo ? '' : ' (parcial)'}
              {a.inicio ? ` · começa em ${MESES[a.inicio - 1]}` : ''}
            </div>
          </div>
          <div>
            <div className="flex h-[64px] items-end gap-[3px]">
              {a.meses.map((v, k) => (
                <div
                  key={k}
                  title={v === null ? `${MESES[k]}: não publicado` : `${MESES[k]}: ${reais(v)}`}
                  className={cn('flex-1 rounded-t-[2px]', v === null ? 'bg-superficie-3' : 'bg-marca-viva')}
                  style={{ height: v === null ? '3px' : `${Math.max(2, Math.round(((v > 0 ? v : 0) / maior) * 100))}%` }}
                />
              ))}
            </div>
            <div className="mt-s1 flex gap-[3px]">
              {INICIAIS.map((m, k) => (
                <div key={k} className="flex-1 text-center text-xs text-texto-3">
                  {m}
                </div>
              ))}
            </div>
          </div>
        </div>
      ))}
    </div>
  )
}

function linhasDaFicha(d: DadosPublicos, f: FichaEc136): [string, string, string][] {
  return [
    [`Receita Corrente Líquida (RCL) do ano anterior (${d.anoRef - 1})`, reais(f.rclAnterior), `RREO do 6º bimestre de ${d.anoRef - 1}, Anexo 3`],
    ['Estoque de precatórios em mora (mais recente)', reais(f.mora), d.endividamento?.periodo ?? '—'],
    ['Mora / RCL', f.razao === null ? '—' : porcento(f.razao, f.razao > 0 && f.razao < 0.01 ? 4 : 2), 'cálculo'],
    ['% obrigatória de repasse (§ 23 da EC 136/2025)', porcento(f.aliquota), 'cálculo'],
    ['Valor obrigatório de repasse (% × RCL)', reais(f.repasse), 'cálculo'],
    [`Média das RCLs dos últimos ${f.anosRcl} anos`, reais(f.mediaRcl), `RREO do 6º bimestre de ${d.rcl.filter((x) => x.valor !== null).map((x) => x.ano).join(', ')}`],
    [`Valor médio da dívida em precatórios (${f.anosPrecatorios} exercícios)`, reais(f.mediaPrecatorios), `RGF, Anexo 2, em 31/12 de ${d.precatoriosNoAno.filter((x) => x.valor !== null).map((x) => x.ano).join(', ')}`],
  ]
}

export function PainelDadosPublicos({
  dados,
  linha,
  mudarLinha,
  calendario,
  dotacao,
  ficha,
  aplicados,
}: {
  dados: DadosPublicos
  linha: string
  mudarLinha: (l: string) => void
  calendario: AnoDePagamentos[]
  dotacao: { ano: number; valor: number }[]
  ficha: FichaEc136
  /** O que a busca preencheu no Radar. */
  aplicados: string[]
}) {
  const [aviso, setAviso] = useState('')
  const en = dados.endividamento
  const ficha7 = linhasDaFicha(dados, ficha)

  async function copiarFicha() {
    const texto = ['Campo\tValor\tFonte', ...ficha7.map((l) => l.join('\t'))].join('\n')
    const ok = await copiarTexto(texto)
    setAviso(ok ? 'Ficha copiada. Cole na planilha do fundo (cada campo vai para uma célula).' : 'O navegador não deixou copiar.')
  }

  return (
    <div className="space-y-s4 rounded-cartao border border-borda p-s4">
      <div className="flex flex-wrap items-baseline justify-between gap-s2">
        <div className="text-corpo font-semibold text-texto">Dados públicos de {rotuloDoEnte(dados.ente)}</div>
        <div className="text-xs text-texto-3">
          SICONFI (Tesouro Nacional), consultado em {data(dados.consultadoEm)} · população {dados.ente.populacao.toLocaleString('pt-BR')}
        </div>
      </div>

      {aplicados.length > 0 && (
        <div className="flex items-start gap-s2 rounded-campo border border-sucesso-borda bg-sucesso-fundo px-s3 py-s2 text-corpo text-sucesso">
          <CheckCircle2 className="mt-[2px] h-[16px] w-[16px] shrink-0" />
          <div>Preenchido no Radar: {aplicados.join('; ')}.</div>
        </div>
      )}
      {dados.avisos.map((a) => (
        <div key={a} className="flex items-start gap-s2 rounded-campo border border-aviso-borda bg-aviso-fundo px-s3 py-s2 text-corpo text-aviso">
          <AlertTriangle className="mt-[2px] h-[16px] w-[16px] shrink-0" />
          <div>{a}</div>
        </div>
      ))}

      <div className="grid gap-s3 sm:grid-cols-2 lg:grid-cols-4">
        <Numero rotulo={`RCL de ${dados.anoRef - 1}`} valor={dados.rclAnterior ? reaisCurto(dados.rclAnterior) : '—'} apoio="define o teto da EC 136" />
        <Numero
          rotulo="RCL dos últimos 12 meses"
          valor={dados.rcl12Meses ? reaisCurto(dados.rcl12Meses.valor) : '—'}
          apoio={dados.rcl12Meses?.periodo.replace('12 meses ', '')}
        />
        <Numero
          rotulo="Precatórios declarados no RGF"
          valor={en ? reaisCurto(en.vencidos + en.aVencer) : '—'}
          apoio={en ? `${reaisCurto(en.vencidos)} vencidos · ${reaisCurto(en.aVencer)} a vencer` : undefined}
        />
        <Numero
          rotulo="Dívida consolidada líquida"
          valor={en?.dclPct !== null && en?.dclPct !== undefined ? `${porcento(en.dclPct)} da RCL` : '—'}
          apoio={en ? en.periodo : undefined}
        />
      </div>

      <div className="space-y-s3">
        <div className="text-corpo font-semibold text-texto">Pagamentos de precatórios, mês a mês</div>
        <Field
          label="Linha contábil dos precatórios"
          hint="O Radar escolhe sozinho: Encargos Especiais (estados) ou Ação Judiciária (municípios). Troque se o ente lança em outra linha."
          className="max-w-[560px]"
        >
          <Select value={linha} onChange={(e) => mudarLinha(e.target.value)}>
            {opcoesDeLinha(dados).map((o) => (
              <option key={o.chave} value={o.chave}>
                {o.rotulo}
              </option>
            ))}
          </Select>
        </Field>
        {calendario.some((a) => a.total > 0) ? (
          <Calendario anos={calendario} />
        ) : (
          <p className="text-corpo text-texto-2">Sem pagamentos nessa linha nos últimos 3 anos.</p>
        )}
        {dotacao.length > 0 && (
          <ul className="list-disc space-y-s1 pl-s5 text-corpo text-texto-2">
            {dotacao.map((dt) => {
              const pago = calendario.find((a) => a.ano === dt.ano)
              return (
                <li key={dt.ano}>
                  Lei orçamentária de {dt.ano}: {reaisCurto(dt.valor)} reservados nessa linha
                  {pago && pago.total > 0 ? `; pagos ${reaisCurto(pago.total)}${pago.completo ? '' : ' até agora'} (${porcento((pago.total / dt.valor) * 100, 0)})` : ''}.
                </li>
              )
            })}
          </ul>
        )}
      </div>

      <div className="space-y-s2">
        <div className="flex flex-wrap items-center justify-between gap-s2">
          <div className="text-corpo font-semibold text-texto">Ficha EC 136/2025 (para os fundos)</div>
          <Button variant="secondary" size="sm" icon={<ClipboardCopy className="h-[14px] w-[14px]" />} onClick={copiarFicha}>
            Copiar a ficha
          </Button>
        </div>
        {aviso && <p className="text-xs text-texto-2">{aviso}</p>}
        <div className="overflow-x-auto">
          <table className="w-full text-corpo">
            <tbody>
              {ficha7.map(([campo, valor, fonte]) => (
                <tr key={campo}>
                  <td className="border-b border-borda px-s2 py-s1 text-texto-2">{campo}</td>
                  <td className="border-b border-borda px-s2 py-s1 font-medium text-texto">{valor}</td>
                  <td className="border-b border-borda px-s2 py-s1 text-xs text-texto-3">{fonte}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <details className="text-xs text-texto-3">
        <summary className="cursor-pointer text-marca-texto">Fontes da consulta</summary>
        <ul className="mt-s1 space-y-s1">
          {dados.fontes.map((f) => (
            <li key={f.url}>
              <a href={f.url} target="_blank" rel="noreferrer" className="break-all text-marca-texto underline">
                {f.titulo}
              </a>
            </li>
          ))}
        </ul>
      </details>
    </div>
  )
}
