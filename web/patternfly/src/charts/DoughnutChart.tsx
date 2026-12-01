import {
  TEXT_COLOR,
  TOOLTIP_STYLE,
  escapeHtml,
  legendHeight,
  useEChart,
  type ChartSize,
  type EChartsCoreOption,
  type LegendMetrics,
  type Obj,
} from './chartSetup'

interface DoughnutData {
  labels?: string[]
  datasets?: Record<string, unknown>[]
  layout?: string
  legendLabel?: string
  legendColumns?: Array<{ label?: string; values?: unknown[]; total?: boolean | string | number }>
  note?: string
  centerValue?: string | number
  centerLabel?: string
}

export interface DoughnutConfig {
  labels: string[]
  datasets: Obj[]
  cutout: number
  legend: LegendMetrics & { icon: string; filter?: (index: number) => boolean }
  label: { fontSize: number; formatter: (value: number, total: number) => string }
  tooltip: (label: string, value: number, total: number) => string
  graphic?: (center: [number, number]) => Obj[]
}

const pick = (v: unknown, i: number): string | undefined =>
  (Array.isArray(v) ? (v.length ? v[i % v.length] : undefined) : v) as string | undefined

const sum = (values: number[]) => values.reduce((a, b) => a + (Number(b) || 0), 0)

// Lays out Chart.js-style doughnut datasets as concentric ECharts pie rings
// (dataset 0 outermost), leaving room for the bottom legend.
export function doughnutOption(cfg: DoughnutConfig, size: ChartSize): EChartsCoreOption {
  const legendNames = cfg.labels.filter((_, i) => !cfg.legend.filter || cfg.legend.filter(i))
  const legendH = legendHeight(legendNames, size.width, cfg.legend)
  const legendGap = legendNames.length > 0 ? 16 : 0
  const plotH = Math.max(size.height - legendH - legendGap, 40)
  const outer = Math.max(Math.min(size.width, plotH) / 2 - 8, 10)
  const inner = outer * cfg.cutout
  const center: [number, number] = [size.width / 2, plotH / 2 + 4]
  const ringW = (outer - inner) / Math.max(cfg.datasets.length, 1)

  const series = cfg.datasets.map((ds, k) => {
    const values = ((ds.data as unknown[]) || []).map(v => Number(v) || 0)
    const total = sum(values)
    const hoverOffset = Number(ds.hoverOffset ?? 4)
    return {
      type: 'pie',
      name: `ds-${k}`,
      center,
      radius: [outer - ringW * (k + 1), outer - ringW * k],
      startAngle: 90,
      clockwise: true,
      avoidLabelOverlap: false,
      stillShowZeroSum: false,
      labelLine: { show: false },
      label: {
        show: true,
        position: 'inside',
        color: '#ffffff',
        fontWeight: 'bold',
        fontSize: cfg.label.fontSize,
        formatter: (p: { value: number }) => cfg.label.formatter(p.value, total),
      },
      emphasis: { scale: hoverOffset > 0, scaleSize: hoverOffset, label: { show: true } },
      data: values.map((value, i) => ({
        name: cfg.labels[i] ?? '',
        value,
        itemStyle: {
          color: pick(ds.backgroundColor, i),
          borderColor: pick(ds.borderColor, i) ?? '#ffffff',
          borderWidth: Number(ds.borderWidth ?? 2),
        },
      })),
    }
  })

  return {
    textStyle: { fontFamily: 'inherit' },
    tooltip: {
      ...TOOLTIP_STYLE,
      trigger: 'item',
      formatter: (p: { name: string; value: number; seriesIndex: number; marker: string }) => {
        const values = ((cfg.datasets[p.seriesIndex]?.data as unknown[]) || []).map(v => Number(v) || 0)
        return `${p.marker}${escapeHtml(cfg.tooltip(p.name, p.value, sum(values)))}`
      },
    },
    legend: {
      show: legendNames.length > 0,
      data: legendNames,
      left: 8,
      bottom: 0,
      width: Math.max(size.width - 16, 1),
      height: legendH,
      icon: cfg.legend.icon,
      itemWidth: cfg.legend.itemWidth,
      itemHeight: cfg.legend.itemHeight,
      itemGap: cfg.legend.itemGap,
      textStyle: { color: TEXT_COLOR, fontSize: cfg.legend.fontSize },
    },
    graphic: cfg.graphic?.(center) ?? [],
    series,
  }
}

const percentOf = (value: number, total: number) => (total > 0 ? Math.round((value / total) * 1000) / 10 : 0)

function contrastText(color: string | undefined): string {
  const hex = color?.match(/^#([\da-f]{3}|[\da-f]{6})$/i)?.[1]
  const rgb = color?.match(/^rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/i)
  const source = hex
    ? (hex.length === 3 ? hex.split('').map(value => value + value).join('') : hex).match(/../g)?.map(value => Number.parseInt(value, 16))
    : rgb?.slice(1).map(Number)
  if (!source) return '#151515'
  const channels = source.map(channel => {
    const value = channel / 255
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  })
  return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722 > 0.179 ? '#151515' : '#ffffff'
}

function flatDoughnutOption(data: DoughnutData): EChartsCoreOption {
  const dataset = (data.datasets || [])[0] as Obj | undefined
  const values = ((dataset?.data as unknown[]) || []).map(value => Number(value) || 0)
  const total = sum(values)

  return {
    textStyle: { fontFamily: 'inherit' },
    tooltip: {
      ...TOOLTIP_STYLE,
      trigger: 'item',
      formatter: (p: { seriesIndex: number; marker: string }) => {
        const index = p.seriesIndex
        const label = data.labels?.[index] || ''
        return `${p.marker}${escapeHtml(`${label}: ${percentOf(values[index] || 0, total)}%`)}`
      },
    },
    grid: { top: 4, right: 0, bottom: 4, left: 0 },
    xAxis: { type: 'value', max: 100, show: false },
    yAxis: { type: 'category', data: [''], show: false },
    legend: { show: false },
    series: values.map((value, index) => ({
      type: 'bar',
      name: data.labels?.[index] || '',
      stack: 'flat-doughnut',
      barWidth: 24,
      label: {
        show: percentOf(value, total) >= 10,
        position: 'inside',
        color: contrastText(pick(dataset?.backgroundColor, index)),
        fontSize: 12,
        formatter: `${percentOf(value, total)}%`,
      },
      emphasis: { focus: 'series' },
      data: [percentOf(value, total)],
      itemStyle: {
        color: pick(dataset?.backgroundColor, index),
        borderColor: 'rgba(255,255,255,0.72)',
        borderType: 'dashed',
        borderWidth: 1,
        borderRadius: index === 0
          ? [4, 0, 0, 4]
          : index === values.length - 1
            ? [0, 4, 4, 0]
            : 0,
      },
    })),
  }
}

function centerGraphic(center: [number, number], value: string | number | undefined, label: string | undefined): Obj[] {
  if (value === undefined || value === null) return []
  const hasLabel = !!label
  return [
    {
      type: 'text',
      x: center[0],
      y: center[1] + (hasLabel ? -8 : 0),
      silent: true,
      style: { text: String(value), fill: '#151515', font: '600 24px RedHatText, sans-serif', align: 'center', verticalAlign: 'middle' },
    },
    ...(hasLabel ? [{
      type: 'text',
      x: center[0],
      y: center[1] + 14,
      silent: true,
      style: { text: label, fill: TEXT_COLOR, font: '12px RedHatText, sans-serif', align: 'center', verticalAlign: 'middle' },
    }] : []),
  ]
}

function legendNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const number = Number(value)
    return Number.isFinite(number) ? number : null
  }
  return null
}

function formatLegendValue(value: unknown): string {
  const number = legendNumber(value)
  if (number === null) return value == null ? '—' : String(value)
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(number)
}

function legendTotal(column: NonNullable<DoughnutData['legendColumns']>[number]): unknown {
  if (typeof column.total === 'string' || typeof column.total === 'number') return column.total
  if (column.total === false) return '—'
  const values = (column.values || []).filter(value => value !== null && value !== undefined && value !== '')
  const numbers = values.map(legendNumber)
  return values.length > 0 && numbers.every((value): value is number => value !== null)
    ? sum(numbers)
    : '—'
}

function FlatLegend({ data }: { data: DoughnutData }) {
  const dataset = (data.datasets || [])[0] as Obj | undefined
  const values = ((dataset?.data as unknown[]) || []).map(value => Number(value) || 0)
  const total = sum(values)

  return (
    <ul className="flat-doughnut-legend" aria-label="Chart values">
      {(data.labels || []).map((label, index) => (
        <li key={`${label}-${index}`}>
          <i style={{ backgroundColor: pick(dataset?.backgroundColor, index) }} />
          <span>{label}</span>
          <strong>{percentOf(values[index] || 0, total)}%</strong>
        </li>
      ))}
    </ul>
  )
}

function chartAriaLabel(data: DoughnutData): string {
  const values = (((data.datasets || [])[0] as Obj | undefined)?.data as unknown[] || []).map(value => Number(value) || 0)
  const total = sum(values)
  const items = (data.labels || []).map((label, index) => `${label}: ${percentOf(values[index] || 0, total)}%`)
  return `Doughnut chart${items.length > 0 ? `, ${items.join(', ')}` : ': no data'}`
}

function LargeLegend({ data }: { data: DoughnutData }) {
  const dataset = (data.datasets || [])[0] as Obj | undefined
  const labels = data.labels || []
  const columns = data.legendColumns && data.legendColumns.length > 0
    ? data.legendColumns
    : [{ label: 'Value', values: dataset?.data as unknown[] }]

  return (
    <div className="doughnut-large-legend__table">
      <table>
        <thead>
          <tr>
            <th scope="col">{data.legendLabel || 'Label'}</th>
            {columns.map((column, index) => <th scope="col" key={`${column.label || 'value'}-${index}`}>{column.label || 'Value'}</th>)}
          </tr>
        </thead>
        <tbody>
          {labels.map((label, index) => (
            <tr key={`${label}-${index}`}>
              <th scope="row">
                <span className="doughnut-large-legend__label">
                  <i style={{ backgroundColor: pick(dataset?.backgroundColor, index) }} />
                  {label}
                </span>
              </th>
              {columns.map((column, columnIndex) => (
                <td key={`${label}-${columnIndex}`}>{formatLegendValue(column.values?.[index])}</td>
              ))}
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row">Total</th>
            {columns.map((column, index) => (
              <td key={`total-${index}`}>{formatLegendValue(legendTotal(column))}</td>
            ))}
          </tr>
        </tfoot>
      </table>
    </div>
  )
}

export default function DoughnutChart({ data }: { data: DoughnutData }) {
  const flat = data.layout === 'flat'
  const largeLegend = data.layout === 'large-legend'
  const ref = useEChart(
    (size) => {
      if (flat) return flatDoughnutOption(data)
      return doughnutOption(
        {
          labels: data.labels || [],
          datasets: (data.datasets || []) as Obj[],
          cutout: 0.6,
          legend: { icon: 'rect', fontSize: 12, itemGap: 10, itemWidth: 25, itemHeight: 12, filter: largeLegend ? () => false : undefined },
          label: {
            fontSize: 14,
            formatter: (value, total) => (total === 0 || value === 0 ? '' : `${percentOf(value, total)}%`),
          },
          tooltip: (label, value, total) => `${label}: ${percentOf(value, total)}%`,
          graphic: (center) => centerGraphic(center, data.centerValue, data.centerLabel),
        },
        size,
      )
    },
    null,
    [data, flat, largeLegend],
  )

  return (
    <>
      <div className={`doughnut-diagram${flat ? ' doughnut-diagram--flat' : ''}${largeLegend ? ' doughnut-diagram--large-legend' : ''}`}>
        <div
          className="doughnut-diagram__chart"
          ref={ref}
          role="img"
          aria-label={chartAriaLabel(data)}
        />
        {flat && <FlatLegend data={data} />}
        {largeLegend && <LargeLegend data={data} />}
        {largeLegend && data.note && <div className="doughnut-note">{data.note}</div>}
      </div>
      {!largeLegend && data.note && <div className="doughnut-note">{data.note}</div>}
    </>
  )
}

export { DoughnutChart }
