import { buildCartesian, mergeOptions } from './cartesian'
import { GRID_COLOR, isObj, useEChart, type Obj } from './chartSetup'

interface BackgroundZone {
  from: number
  to: number
  color: string
  label?: string
  labelColor?: string
}

type LineDatasetType = 'line' | 'bar' | 'scatter'

interface LineDataset extends Record<string, unknown> {
  // Omit for the normal line rendering. A line chart can mix these series.
  type?: LineDatasetType
}

type ControlValue = string | number | boolean

interface LineControlOption {
  label: string
  value: ControlValue
}

interface LineControl {
  label: string
  param: string
  options: LineControlOption[]
  selected?: ControlValue
}

interface PartialMarker {
  index?: number
  label?: string
  color?: string
  lineStyle?: 'solid' | 'dashed' | 'dotted'
}

interface LineData {
  labels?: string[]
  datasets?: LineDataset[]
  options?: Record<string, unknown>
  controls?: LineControl[]
  summaryText?: string
  infoText?: string
  partial?: PartialMarker | boolean
  backlogDelta?: number[]
  dailyCreated?: number[]
  dailyCompleted?: number[]
  backgroundZones?: BackgroundZone[] | null
  subtype?: string
}

const DEFAULT_OPTIONS: Obj = {
  plugins: {
    legend: { position: 'top', labels: { padding: 15, font: { size: 12 } } },
    tooltip: { mode: 'index', intersect: false },
    datalabels: { display: false },
  },
  scales: {
    x: { grid: { display: false } },
    y: { beginAtZero: true, grid: { color: GRID_COLOR } },
  },
  interaction: { mode: 'nearest', axis: 'x', intersect: false },
}

function cycleTimeZones(labelCount: number): BackgroundZone[] | null {
  const bucketMaxHours = [1, 4, 8, 24, 48, 72, 168, 336, 672, Infinity]
  const slowIdx = bucketMaxHours.findIndex((h) => h > 48)
  const critIdx = bucketMaxHours.findIndex((h) => h > 168)
  if (!(slowIdx > 0 && critIdx > slowIdx)) return null
  return [
    { from: 0, to: slowIdx, color: 'rgba(129,199,132,0.12)', label: 'Healthy', labelColor: 'rgba(56,142,60,0.5)' },
    { from: slowIdx, to: critIdx, color: 'rgba(255,183,77,0.12)', label: 'Slow', labelColor: 'rgba(230,150,0,0.5)' },
    { from: critIdx, to: labelCount, color: 'rgba(229,115,115,0.12)', label: 'Critical', labelColor: 'rgba(198,40,40,0.5)' },
  ]
}

function validControls(value: unknown): LineControl[] {
  if (!Array.isArray(value)) return []
  return value.filter((control): control is LineControl => (
    isObj(control)
    && typeof control.label === 'string'
    && typeof control.param === 'string'
    && Array.isArray(control.options)
    && control.options.every(option => isObj(option) && typeof option.label === 'string'
      && (typeof option.value === 'string' || typeof option.value === 'number' || typeof option.value === 'boolean'))
  )) as LineControl[]
}

function addPartialMarker(option: Obj, labels: unknown[], partial: PartialMarker | boolean | undefined) {
  if (!partial || labels.length === 0) return
  const config = partial === true ? {} : partial
  const index = Math.max(0, Math.min(labels.length - 1, Math.trunc(config.index ?? labels.length - 1)))
  const series = Array.isArray(option.series) ? option.series : []
  const color = config.color || '#6a6e73'
  const dash = config.lineStyle === 'solid' ? undefined : config.lineStyle === 'dotted' ? [2, 3] : [5, 4]
  series.push({
    id: 'partial-marker',
    type: 'custom',
    silent: true,
    z: 10,
    tooltip: { show: false },
    clip: true,
    encode: { x: 0 },
    data: [[index]],
    renderItem: (params: RenderParams, api: RenderApi) => {
      const x = api.coord([index, 0])[0]
      const cs = params.coordSys
      if (!Number.isFinite(x)) return null
      return {
        type: 'group',
        children: [
          { type: 'line', shape: { x1: x, y1: cs.y, x2: x, y2: cs.y + cs.height }, style: { stroke: color, lineWidth: 1, lineDash: dash } },
          { type: 'text', style: { text: config.label || 'Partial', x: x - 4, y: cs.y + 6, fill: color, font: '11px sans-serif', align: 'right', verticalAlign: 'top' } },
        ],
      }
    },
  })
}

interface RenderApi {
  coord(value: number[]): number[]
}

interface RenderParams {
  dataIndex: number
  coordSys: { x: number; y: number; width: number; height: number }
}

// Zones span category bands (from - 0.5 .. to - 0.5), drawn behind the lines.
function zoneSeries(zones: BackgroundZone[], labelCount: number): Obj {
  return {
    id: 'background-zones',
    type: 'custom',
    silent: true,
    z: 0,
    tooltip: { show: false },
    clip: true,
    encode: { x: 0 },
    data: zones.map((_, i) => [i]),
    renderItem: (params: RenderParams, api: RenderApi) => {
      const zone = zones[params.dataIndex]!
      const cs = params.coordSys
      const x1 = zone.from === 0 ? cs.x : api.coord([zone.from - 0.5, 1])[0]!
      const x2 = zone.to >= labelCount ? cs.x + cs.width : api.coord([zone.to - 0.5, 1])[0]!
      const children: Obj[] = [
        { type: 'rect', shape: { x: x1, y: cs.y, width: x2 - x1, height: cs.height }, style: { fill: zone.color } },
      ]
      if (zone.label) {
        children.push({
          type: 'text',
          style: {
            text: zone.label,
            x: (x1 + x2) / 2,
            y: cs.y + 12,
            fill: zone.labelColor || 'rgba(0,0,0,0.3)',
            font: '10px sans-serif',
            align: 'center',
            verticalAlign: 'bottom',
          },
        })
      }
      return { type: 'group', children }
    },
  }
}

export default function LineChart({
  data,
  controlValues = {},
  onControlChange,
}: {
  data: LineData
  controlValues?: Record<string, ControlValue>
  onControlChange?: (param: string, value: ControlValue) => void
}) {
  const ref = useEChart(
    (size) => {
      const labels = data.labels || []
      const options = mergeOptions(DEFAULT_OPTIONS, data.options)

      let afterBody: ((idx: number) => string[]) | undefined
      if (data.backlogDelta) {
        const { backlogDelta, dailyCreated, dailyCompleted } = data
        afterBody = (idx) => {
          const lines: string[] = []
          if (dailyCreated && dailyCompleted) {
            lines.push(`Today: +${dailyCreated[idx]} created, +${dailyCompleted[idx]} closed`)
          }
          const delta = backlogDelta[idx]!
          if (delta > 0) lines.push(`Backlog Delta: +${delta}`)
          else if (delta < 0) lines.push(`Backlog Delta: ${delta}`)
          else lines.push('Backlog Delta: 0 (balanced)')
          return lines
        }
      }

      let zones = data.backgroundZones || null
      if (!zones && data.subtype === 'cycleTimeDistribution' && data.labels) {
        zones = cycleTimeZones(data.labels.length)
      }

      const result = buildCartesian('line', labels, (data.datasets || []) as Obj[], options, size, {
        tooltipAfterBody: afterBody,
        extraSeries: zones?.length ? [zoneSeries(zones, labels.length)] : [],
      })
      addPartialMarker(result.option as Obj, labels, data.partial)
      return result.option
    },
    null,
    [data],
  )

  const controls = validControls(data.controls)

  return (
    <div className="line-chart">
      {data.summaryText && <div className="line-chart__summary">{data.summaryText}</div>}
      {(controls.length > 0 || data.infoText) && (
        <div className="line-chart__header">
          {controls.length > 0 && (
            <div className="line-chart__controls" aria-label="Chart filters">
              {controls.map(control => {
                const selected = controlValues[control.param] ?? control.selected ?? control.options[0]?.value
                return (
                  <div className="line-chart__control" key={control.param}>
                    <span className="line-chart__control-label">{control.label}</span>
                    <div className="line-chart__control-options" role="group" aria-label={control.label}>
                      {control.options.map(option => (
                        <button
                          className={`line-chart__control-option${selected === option.value ? ' line-chart__control-option--selected' : ''}`}
                          key={String(option.value)}
                          type="button"
                          onClick={() => onControlChange?.(control.param, option.value)}
                        >
                          {option.label}
                        </button>
                      ))}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
          {data.infoText && <div className="line-chart__info">{data.infoText}</div>}
        </div>
      )}
      <div className="line-diagram" ref={ref} />
    </div>
  )
}

export { LineChart }
