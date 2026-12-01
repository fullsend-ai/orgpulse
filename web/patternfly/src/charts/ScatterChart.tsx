import { buildCartesian } from './cartesian'
import { GRID_COLOR, useEChart, type Obj } from './chartSetup'

interface ScatterDataset {
  data?: Array<{ x: string | number; y: string | number }>
  [key: string]: unknown
}

interface ScatterData {
  datasets?: ScatterDataset[]
  options?: Record<string, unknown>
}

const DEFAULT_OPTIONS: Obj = {
  plugins: {
    legend: { display: true, position: 'top', labels: { padding: 15, font: { size: 12 } } },
    tooltip: { mode: 'point', intersect: false },
  },
  scales: {
    x: { type: 'linear', position: 'bottom', beginAtZero: true, grid: { color: GRID_COLOR } },
    y: { type: 'linear', beginAtZero: true, grid: { color: GRID_COLOR } },
  },
  interaction: { mode: 'nearest', intersect: false },
}

export default function ScatterChart({ data }: { data: ScatterData }) {
  const ref = useEChart(
    (size) => {
      const options = data.options ? { ...DEFAULT_OPTIONS, ...data.options } : DEFAULT_OPTIONS
      return buildCartesian('scatter', [], (data.datasets || []) as Obj[], options, size).option
    },
    null,
    [data],
  )

  return <div className="scatter-diagram" ref={ref} />
}

export { ScatterChart }
