import { doughnutOption } from './DoughnutChart'
import {
  STAGE_DOUGHNUT_COLOR_MAP,
  stageDoughnutFallbackColor,
  formatTime,
  useEChart,
} from './chartSetup'

interface Stage {
  label: string
  value: number
}

interface StageDoughnutData {
  stages?: Stage[]
  resolvedCount?: number
  note?: string
}

export default function StageDoughnut({ data }: { data: StageDoughnutData }) {
  const stages = data.stages || []
  const resolvedCount = data.resolvedCount || 0

  const ref = useEChart(
    (size) => {
      if (stages.length === 0) return null
      let fallbackIdx = 0
      const labels = stages.map((s) => s.label)
      const values = stages.map((s) => s.value)
      const colors = stages.map((s) => STAGE_DOUGHNUT_COLOR_MAP[s.label] ?? stageDoughnutFallbackColor(fallbackIdx++))
      const total = values.reduce((a, b) => a + b, 0)
      const pct = (value: number, t: number) => (t > 0 ? Math.round((value / t) * 1000) / 10 : 0)

      return doughnutOption(
        {
          labels,
          datasets: [{ data: values, backgroundColor: colors }],
          cutout: 0.55,
          legend: {
            icon: 'circle',
            fontSize: 11,
            itemGap: 15,
            itemWidth: 10,
            itemHeight: 10,
            filter: (i) => total > 0 && values[i]! / total >= 0.01,
          },
          label: {
            fontSize: 12,
            formatter: (value, t) => {
              if (t === 0 || value === 0) return ''
              const p = pct(value, t)
              return p < 4 ? '' : `${p}%`
            },
          },
          tooltip: (label, hours, t) => `${label}: ${pct(hours, t)}% (median ${formatTime(hours)})`,
          graphic: ([cx, cy]) => [
            {
              type: 'text',
              silent: true,
              x: cx,
              y: cy - 8,
              style: { text: String(resolvedCount), font: 'bold 20px sans-serif', fill: '#151515', align: 'center', verticalAlign: 'middle' },
            },
            {
              type: 'text',
              silent: true,
              x: cx,
              y: cy + 12,
              style: { text: 'resolved', font: '11px sans-serif', fill: '#6a6e73', align: 'center', verticalAlign: 'middle' },
            },
          ],
        },
        size,
      )
    },
    null,
    [data, stages, resolvedCount],
  )

  if (stages.length === 0) return null

  return (
    <>
      <div className="stagedoughnut-chart" ref={ref} />
      {data.note && (
        <div
          style={{
            fontSize: '11px',
            color: '#6a6e73',
            textAlign: 'center',
            marginTop: '6px',
            padding: '0 10px',
          }}
        >
          {data.note}
        </div>
      )}
    </>
  )
}

export { StageDoughnut }
