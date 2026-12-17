import RadarSimples from '@/modules/radar-simples/RadarSimples'
import { CabecalhoDaAba } from '@/pages/inteligencia/compartilhado'

// Radar de Precatórios (EC 136/2025): a sexta aba do Quadro econômico.
// Desde 17/12/2026 é a versão simples (src/modules/radar-simples): suba os
// documentos indicados e veja quando o ente paga o precatório ou o orçamento,
// com a defesa técnica pronta.
export default function RadarPrecatorios() {
  return (
    <div className="space-y-s4">
      <CabecalhoDaAba
        titulo="Radar de precatórios"
        apoio="Quando o ente devedor paga um precatório ou um orçamento (LOA): suba os documentos indicados e veja a data e a defesa técnica."
      />
      <RadarSimples />
    </div>
  )
}
