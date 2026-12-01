import {
  GRID_COLOR,
  PALETTE,
  TEXT_COLOR,
  TOOLTIP_STYLE,
  escapeHtml,
  formatNumber,
  isObj,
  legendHeight,
  legendWidth,
  logAxisLabel,
  tooltipHtml,
  type ChartSize,
  type EChartsCoreOption,
  type LegendMetrics,
  type Obj,
} from './chartSetup'

// Translates the Chart.js-style payloads produced by workflows (data.labels,
// data.datasets, options.scales/plugins) into ECharts options so the ingested
// JSON format stays unchanged.

export type Kind = 'line' | 'bar' | 'scatter'

type DatasetKind = Kind

export interface TooltipItem {
  datasetIndex: number
  dataIndex: number
  label: string
  value: unknown
  datasetLabel: string
}

export interface CartesianHooks {
  tooltipLabel?: (item: TooltipItem) => string
  tooltipAfterBody?: (dataIndex: number) => string[]
  categoryLabel?: (label: string) => string
  barLabel?: (datasetIndex: number, dataIndex: number, value: unknown) => Obj | null
  extraSeries?: Obj[]
}

export interface CartesianResult {
  option: EChartsCoreOption
  // ECharts series index → source dataset index (-1 for helper series)
  seriesDataset: number[]
  horizontal: boolean
}

const obj = (v: unknown): Obj => (isObj(v) ? v : {})
const first = (v: unknown): string | undefined =>
  (Array.isArray(v) ? v[0] : v) as string | undefined
const pick = (v: unknown, i: number): string | undefined =>
  (Array.isArray(v) ? (v.length ? v[i % v.length] : undefined) : v) as string | undefined

function num(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null
  const n = typeof v === 'number' ? v : Number(v)
  return Number.isFinite(n) ? n : null
}

function isTransparent(c: string | undefined): boolean {
  if (!c) return true
  const s = c.replace(/\s/g, '').toLowerCase()
  return s === 'transparent' || /^rgba\(.*,0(\.0*)?\)$/.test(s)
}

const SYMBOLS: Record<string, string> = {
  circle: 'circle',
  rect: 'rect',
  rectRounded: 'roundRect',
  rectRot: 'diamond',
  triangle: 'triangle',
  cross: 'path://M4,0h2v4h4v2h-4v4h-2v-4h-4v-2h4z',
  crossRot: 'path://M1,0l4,4l4,-4l1,1l-4,4l4,4l-1,1l-4,-4l-4,4l-1,-1l4,-4l-4,-4z',
  star: 'path://M5,0l1.2,3.6h3.8l-3,2.3l1.1,3.6l-3.1,-2.2l-3.1,2.2l1.1,-3.6l-3,-2.3h3.8z',
  line: 'path://M0,4h10v2h-10z',
  dash: 'path://M0,4h6v2h-6z',
}

const symbolFor = (style: unknown): string => SYMBOLS[String(style)] ?? 'circle'

function stepFor(stepped: unknown): string | false {
  if (stepped === true || stepped === 'before') return 'start'
  if (stepped === 'after') return 'end'
  if (stepped === 'middle') return 'middle'
  return false
}

// A dataset can override a cartesian chart's top-level type. Keep unknown
// values on the established top-level renderer rather than failing a chart.
function datasetKind(value: unknown, fallback: Kind): DatasetKind {
  if (value === 'line' || value === 'bar' || value === 'scatter') return value
  return fallback
}

function fontSize(font: unknown, fallback: number): number {
  return num(obj(font).size) ?? fallback
}

interface AxisInfo {
  id: string
  dir: 'x' | 'y'
  scale: Obj
}

function axisDir(id: string, scale: Obj): 'x' | 'y' {
  if (scale.axis === 'x' || scale.axis === 'y') return scale.axis
  if (id.startsWith('x')) return 'x'
  if (id.startsWith('y')) return 'y'
  return scale.position === 'left' || scale.position === 'right' ? 'y' : 'x'
}

function resolveFillTarget(fill: unknown, index: number, count: number): number | null {
  let target: number | null = null
  if (typeof fill === 'number') target = fill
  else if (typeof fill === 'string') {
    if (/^[+-]\d+$/.test(fill)) target = index + parseInt(fill, 10)
    else if (/^\d+$/.test(fill)) target = parseInt(fill, 10)
  }
  if (target === null || target === index || target < 0 || target >= count) return null
  return target
}

function areaOrigin(fill: unknown): string | null {
  if (fill === true || fill === 'origin') return 'auto'
  if (fill === 'start') return 'start'
  if (fill === 'end') return 'end'
  return null
}

export function buildCartesian(
  kind: Kind,
  labels: unknown[],
  datasets: Obj[],
  options: Obj,
  size: ChartSize,
  hooks: CartesianHooks = {},
): CartesianResult {
  const horizontal = kind !== 'scatter' && options.indexAxis === 'y'
  const scales = obj(options.scales)
  const plugins = obj(options.plugins)
  const hasBars = kind === 'bar' || datasets.some(ds => ds.type === 'bar')
  const indexDir: 'x' | 'y' = horizontal ? 'y' : 'x'

  const datasetAxes = datasets.map(ds => {
    const xId = String(ds.xAxisID ?? 'x')
    const yId = String(ds.yAxisID ?? 'y')
    return { x: xId, y: yId }
  })

  const axes = new Map<string, AxisInfo>()
  const addAxis = (id: string, dirHint?: 'x' | 'y') => {
    if (axes.has(id)) return
    const scale = obj(scales[id])
    axes.set(id, { id, dir: dirHint && !scales[id] ? dirHint : axisDir(id, scale), scale })
  }
  addAxis('x', 'x')
  addAxis('y', 'y')
  Object.keys(scales).forEach(id => addAxis(id))
  datasetAxes.forEach(a => {
    addAxis(a.x, 'x')
    addAxis(a.y, 'y')
  })
  const used = new Set(datasetAxes.flatMap(a => [a.x, a.y]))
  if (datasets.length === 0) used.add('x').add('y')
  const axisList = [...axes.values()].filter(a => used.has(a.id) || a.id === 'x' || a.id === 'y')
  const xAxes = axisList.filter(a => a.dir === 'x')
  const yAxes = axisList.filter(a => a.dir === 'y')
  const axisIndex = new Map<string, number>()
  xAxes.forEach((a, i) => axisIndex.set(a.id, i))
  yAxes.forEach((a, i) => axisIndex.set(a.id, i))

  const isIndexAxis = (a: AxisInfo) => kind !== 'scatter' && a.dir === indexDir
  const isLogAxis = (a: AxisInfo | undefined) => a?.scale.type === 'logarithmic'
  const valueAxisOf = (i: number): AxisInfo | undefined =>
    axes.get(horizontal ? datasetAxes[i]!.x : datasetAxes[i]!.y)
  const stackedAxis = (a: AxisInfo | undefined) => !!a?.scale.stacked

  const anyIndexStacked = axisList.some(a => isIndexAxis(a) && a.scale.stacked)

  const buildAxis = (a: AxisInfo) => {
    const s = a.scale
    const ticks = obj(s.ticks)
    const grid = obj(s.grid)
    const title = obj(s.title)
    const index = isIndexAxis(a)
    const type =
      s.type === 'logarithmic'
        ? 'log'
        : s.type === 'time' || s.type === 'timeseries'
          ? 'time'
          : index && s.type !== 'linear'
            ? 'category'
            : 'value'
    const axis: Obj = {
      type,
      show: s.display !== false,
      splitLine: { show: grid.display !== false, lineStyle: { color: (grid.color as string) ?? GRID_COLOR } },
      axisLabel: {
        show: ticks.display !== false,
        color: (ticks.color as string) ?? TEXT_COLOR,
        fontSize: fontSize(ticks.font, 12),
        hideOverlap: true,
      },
      axisLine: { show: true, lineStyle: { color: 'rgba(0, 0, 0, 0.25)' } },
    }
    if (typeof s.position === 'string' && ['top', 'bottom', 'left', 'right'].includes(s.position)) {
      axis.position = s.position
    }
    if (num(ticks.minRotation) !== null) (axis.axisLabel as Obj).rotate = num(ticks.minRotation)
    if (title.display && title.text) {
      axis.name = Array.isArray(title.text) ? title.text.join(' ') : String(title.text)
      axis.nameLocation = 'middle'
      axis.nameGap = a.dir === 'y' ? 40 : 28
      axis.nameTextStyle = { color: (title.color as string) ?? TEXT_COLOR, fontSize: fontSize(title.font, 12) }
    }
    if (type === 'category') {
      axis.data = labels.map(l => (Array.isArray(l) ? l.join(' ') : String(l ?? '')))
      axis.boundaryGap = s.offset !== undefined ? !!s.offset : hasBars
      // Chart.js lists categories top-to-bottom on a vertical index axis.
      axis.inverse = a.dir === 'y' ? !s.reverse : !!s.reverse
      if (hooks.categoryLabel) {
        const fmt = hooks.categoryLabel
        ;(axis.axisLabel as Obj).formatter = (v: string) => fmt(v)
      }
      return axis
    }
    axis.inverse = !!s.reverse
    const min = num(s.min)
    const max = num(s.max)
    const sMin = num(s.suggestedMin)
    const sMax = num(s.suggestedMax)
    if (min !== null) axis.min = min
    else if (sMin !== null) axis.min = (v: { min: number }) => Math.min(v.min, sMin)
    if (max !== null) axis.max = max
    else if (sMax !== null) axis.max = (v: { max: number }) => Math.max(v.max, sMax)
    if (type === 'log') {
      ;(axis.axisLabel as Obj).formatter = logAxisLabel
      return axis
    }
    const valueIsBarBase = hasBars && !index && kind !== 'scatter'
    const beginAtZero = s.beginAtZero !== undefined ? !!s.beginAtZero : valueIsBarBase
    axis.scale = !beginAtZero
    const step = num(ticks.stepSize)
    if (step !== null && step > 0) axis.minInterval = step
    if (num(ticks.precision) === 0) axis.minInterval = 1
    return axis
  }

  const legendOpts = obj(plugins.legend)
  const legendLabels = obj(legendOpts.labels)
  const hiddenNames: Record<string, boolean> = {}

  const orders = datasets.map(ds => num(ds.order) ?? 0)
  const maxOrder = Math.max(0, ...orders)

  const series: Obj[] = []
  const seriesDataset: number[] = []
  const valuesByDataset: Array<Array<number | null>> = []
  const smoothByDataset: Array<number | false> = []

  datasets.forEach((ds, i) => {
    const type = datasetKind(ds.type, kind)
    const name = ds.label != null ? String(ds.label) : ''
    if (ds.hidden && name) hiddenNames[name] = false
    const ax = datasetAxes[i]!
    const base: Obj = {
      id: `ds-${i}`,
      name,
      xAxisIndex: axisIndex.get(ax.x) ?? 0,
      yAxisIndex: axisIndex.get(ax.y) ?? 0,
      z: 3 + (maxOrder - orders[i]!),
    }
    const raw = Array.isArray(ds.data) ? (ds.data as unknown[]) : []
    const color = first(ds.borderColor) ?? first(ds.backgroundColor) ?? PALETTE[i % PALETTE.length]!
    const bg = first(ds.backgroundColor)

    if (kind === 'scatter' || type === 'scatter') {
      const points = raw.map(p => {
        if (isObj(p)) return [num(p.x), num(p.y)]
        // Mixed line/bar/scatter charts use the category labels shared by all
        // datasets, so scalar values are valid scatter points at their index.
        if (kind !== 'scatter') return num(p)
        return [null, null]
      })
      const radius = num(ds.pointRadius) ?? 3
      const hover = num(ds.pointHoverRadius) ?? radius + 1
      series.push({
        ...base,
        type: 'scatter',
        data: points,
        symbol: symbolFor(ds.pointStyle),
        symbolSize: radius * 2,
        itemStyle: {
          color: first(ds.pointBackgroundColor) ?? (isTransparent(bg) ? color : bg),
          borderColor: first(ds.pointBorderColor) ?? first(ds.borderColor),
          borderWidth: num(ds.pointBorderWidth) ?? num(ds.borderWidth) ?? 1,
        },
        emphasis: { scale: radius > 0 ? hover / radius : true },
      })
      seriesDataset.push(i)
      valuesByDataset.push([])
      smoothByDataset.push(false)
      return
    }

    const valueAxis = valueAxisOf(i)
    const log = isLogAxis(valueAxis)
    const values = raw.map(v => {
      const n = isObj(v) ? num(horizontal ? v.x : v.y) : num(v)
      return log && n !== null && n <= 0 ? null : n
    })
    valuesByDataset.push(values)
    const stacked = stackedAxis(valueAxis) || anyIndexStacked
    const stack = stacked ? String(ds.stack ?? `stack-${valueAxis?.id ?? 'v'}`) : undefined

    if (type === 'bar') {
      const perItem = Array.isArray(ds.backgroundColor) || Array.isArray(ds.borderColor)
      const cp = num(ds.categoryPercentage) ?? 0.8
      const bp = num(ds.barPercentage) ?? 0.9
      series.push({
        ...base,
        type: 'bar',
        stack,
        data: values.map((v, j) => {
          const item: Obj = { value: v }
          if (perItem) item.itemStyle = { color: pick(ds.backgroundColor, j), borderColor: pick(ds.borderColor, j) }
          const label = hooks.barLabel?.(i, j, v)
          if (label) item.label = label
          return item
        }),
        itemStyle: {
          color: bg ?? PALETTE[i % PALETTE.length],
          borderColor: first(ds.borderColor),
          borderWidth: num(ds.borderWidth) ?? 0,
          borderRadius: num(ds.borderRadius) ?? 0,
        },
        barWidth: num(ds.barThickness) ?? undefined,
        barMaxWidth: num(ds.maxBarThickness) ?? undefined,
        barCategoryGap: `${Math.round((1 - cp) * 100)}%`,
        barGap: stacked ? '0%' : `${Math.round((1 / bp - 1) * 100)}%`,
        emphasis: {
          focus: 'series',
          itemStyle: { shadowBlur: 10, shadowColor: 'rgba(0, 0, 0, 0.25)' },
        },
      })
      seriesDataset.push(i)
      smoothByDataset.push(false)
      return
    }

    const radius = num(ds.pointRadius) ?? 3
    const hover = num(ds.pointHoverRadius) ?? 4
    const tension = num(ds.tension) ?? 0
    const smooth = tension > 0 ? Math.min(tension, 1) : false
    smoothByDataset.push(smooth)
    const dash = Array.isArray(ds.borderDash) && ds.borderDash.length ? ds.borderDash : 'solid'
    const width = num(ds.borderWidth) ?? 3
    const line: Obj = {
      ...base,
      type: 'line',
      stack,
      stackStrategy: 'all',
      data: values.map((v, j) => {
        const point = raw[j]
        return isObj(point) && point.incomplete === true && v !== null
          ? { value: v, itemStyle: { color: '#ffffff', borderColor: color, borderWidth: 2 } }
          : v
      }),
      smooth,
      step: stepFor(ds.stepped),
      connectNulls: !!ds.spanGaps,
      symbol: symbolFor(ds.pointStyle),
      symbolSize: (radius > 0 ? radius : hover) * 2,
      showSymbol: radius > 0,
      itemStyle: {
        color: first(ds.pointBackgroundColor) ?? (isTransparent(bg) ? color : bg),
        borderColor: first(ds.pointBorderColor) ?? color,
        borderWidth: num(ds.pointBorderWidth) ?? 1,
      },
      lineStyle: { color, width, type: dash, opacity: ds.showLine === false ? 0 : 1 },
      emphasis: {
        focus: 'series',
        scale: radius > 0 ? hover / radius : 1,
        lineStyle: { width },
      },
    }
    const origin = areaOrigin(ds.fill)
    if (origin) line.areaStyle = { origin, color: bg ?? color, opacity: bg ? 1 : 0.2 }
    if (isObj(plugins.datalabels) && plugins.datalabels.display === true) {
      line.label = { show: true, position: 'top', color: TEXT_COLOR }
    }
    series.push(line)
    seriesDataset.push(i)
  })

  // Chart.js `fill: "-1"` (or an absolute index) shades the band between two
  // datasets; ECharts draws it as an invisible base line plus a stacked delta.
  datasets.forEach((ds, i) => {
    const type = datasetKind(ds.type, kind)
    if (kind === 'scatter' || type !== 'line') return
    const target = resolveFillTarget(ds.fill, i, datasets.length)
    if (target === null) return
    const own = valuesByDataset[i]!
    const other = valuesByDataset[target]
    if (!other?.length) return
    const ref = series[seriesDataset.indexOf(i)]!
    const bg = first(ds.backgroundColor) ?? first(ds.borderColor) ?? PALETTE[i % PALETTE.length]!
    const common = {
      type: 'line',
      name: ref.name,
      xAxisIndex: ref.xAxisIndex,
      yAxisIndex: ref.yAxisIndex,
      stack: `fill-${i}`,
      stackStrategy: 'all',
      symbol: 'none',
      silent: true,
      z: 1,
      lineStyle: { opacity: 0 },
      tooltip: { show: false },
      emphasis: { disabled: true },
    }
    series.push({ ...common, id: `fillbase-${i}`, data: other, smooth: smoothByDataset[target] ?? false })
    seriesDataset.push(-1)
    series.push({
      ...common,
      id: `fill-${i}`,
      smooth: smoothByDataset[i] ?? false,
      data: own.map((v, j) => (v === null || other[j] == null ? null : v - other[j]!)),
      areaStyle: { color: bg, opacity: isTransparent(bg) ? 0 : 1 },
    })
    seriesDataset.push(-1)
  })

  for (const extra of hooks.extraSeries ?? []) {
    series.push(extra)
    seriesDataset.push(-1)
  }

  const legendNames = [...new Set(datasets.map(ds => (ds.label != null ? String(ds.label) : '')).filter(Boolean))]
  const legendShow = legendOpts.display !== false && legendNames.length > 0
  const legendPos = typeof legendOpts.position === 'string' ? legendOpts.position : 'top'
  const usePoint = !!legendLabels.usePointStyle
  const metrics: LegendMetrics = {
    fontSize: fontSize(legendLabels.font, 12),
    itemGap: num(legendLabels.padding) ?? 10,
    itemWidth: usePoint ? 10 : num(legendLabels.boxWidth) ?? 25,
    itemHeight: usePoint ? 10 : num(legendLabels.boxHeight) ?? 12,
  }

  const titleOpts = obj(plugins.title)
  const titleText = titleOpts.display && titleOpts.text ? String(titleOpts.text) : ''
  const titleH = titleText ? fontSize(titleOpts.font, 14) + 14 : 0

  const pad = { top: 10 + titleH, right: 20, bottom: 10, left: 10 }
  const legend: Obj = {
    show: legendShow,
    data: legendNames,
    selected: hiddenNames,
    icon: usePoint ? symbolFor(legendLabels.pointStyle) : 'rect',
    itemWidth: metrics.itemWidth,
    itemHeight: metrics.itemHeight,
    itemGap: metrics.itemGap,
    textStyle: { color: TEXT_COLOR, fontSize: metrics.fontSize },
  }
  if (legendShow) {
    if (legendPos === 'bottom') {
      legend.bottom = 4
      pad.bottom += legendHeight(legendNames, size.width, metrics)
    } else if (legendPos === 'left' || legendPos === 'right') {
      legend.orient = 'vertical'
      legend[legendPos] = 4
      legend.top = 'middle'
      pad[legendPos] += legendWidth(legendNames, metrics)
    } else {
      legend.top = 4 + titleH
      pad.top += legendHeight(legendNames, size.width, metrics)
    }
  }

  const tooltipOpts = obj(plugins.tooltip)
  const tooltipPrecision = tooltipOpts.maximumFractionDigits
  const tooltipNumberFormat = typeof tooltipPrecision === 'number' && Number.isInteger(tooltipPrecision) && tooltipPrecision >= 0 && tooltipPrecision <= 20
    ? new Intl.NumberFormat(undefined, { maximumFractionDigits: tooltipPrecision })
    : null
  const formatTooltipValue = (value: unknown) => tooltipNumberFormat && typeof value === 'number' && Number.isFinite(value)
    ? tooltipNumberFormat.format(value)
    : formatNumber(value)
  const mode = (tooltipOpts.mode ?? obj(options.interaction).mode ?? (kind === 'scatter' ? 'point' : 'index')) as string
  const axisTrigger = kind !== 'scatter' && (mode === 'index' || mode === 'x' || mode === 'y')

  const labelText = (i: number) => (labels[i] != null ? String(labels[i]) : '')
  const itemLine = (p: Obj): string | null => {
    const si = p.seriesIndex as number
    const di = seriesDataset[si] ?? -1
    if (di < 0) return null
    const value = isObj(p.value) ? (p.value as Obj).value : p.value
    if (value === null || value === undefined || value === '-') return null
    const datasetLabel = String(p.seriesName ?? '')
    const dataIndex = p.dataIndex as number
    let text: string
    const dataset = datasets[di]
    const rawPoint = Array.isArray(dataset?.data) ? dataset.data[dataIndex] : null
    const detail = isObj(rawPoint) ? rawPoint.detail : Array.isArray(dataset?.pointDetails) ? dataset.pointDetails[dataIndex] : null
    if (typeof detail === 'string') {
      text = detail
    } else if (hooks.tooltipLabel) {
      text = hooks.tooltipLabel({ datasetIndex: di, dataIndex, label: labelText(dataIndex), value, datasetLabel })
    } else if (Array.isArray(value)) {
      text = `${datasetLabel ? `${datasetLabel}: ` : ''}(${value.map(formatTooltipValue).join(', ')})`
    } else {
      text = `${datasetLabel ? `${datasetLabel}: ` : ''}${formatTooltipValue(value)}`
    }
    return `${p.marker ?? ''}${escapeHtml(text)}`
  }

  const tooltip: Obj = {
    ...TOOLTIP_STYLE,
    show: tooltipOpts.enabled !== false,
    trigger: axisTrigger ? 'axis' : 'item',
    formatter: (params: Obj | Obj[]) => {
      const list = Array.isArray(params) ? params : [params]
      const lines = list.map(itemLine).filter((l): l is string => l !== null)
      if (!lines.length) return ''
      const dataIndex = list[0]!.dataIndex as number
      const title = kind === 'scatter' ? null : labelText(dataIndex)
      return tooltipHtml(title, lines, hooks.tooltipAfterBody?.(dataIndex) ?? [])
    },
  }
  if (axisTrigger) {
    tooltip.axisPointer = { type: hasBars ? 'shadow' : 'line', axis: indexDir }
  }

  const option: EChartsCoreOption = {
    animation: true,
    animationDuration: 450,
    animationDurationUpdate: 450,
    animationEasing: 'cubicOut',
    animationEasingUpdate: 'cubicOut',
    textStyle: { fontFamily: 'inherit' },
    title: titleText
      ? { text: titleText, left: 'center', top: 4, textStyle: { fontSize: fontSize(titleOpts.font, 14), color: TEXT_COLOR } }
      : undefined,
    legend,
    tooltip,
    grid: { ...pad, outerBoundsMode: 'same', outerBoundsContain: 'all' },
    xAxis: xAxes.map(buildAxis),
    yAxis: yAxes.map(buildAxis),
    series,
  }
  return { option, seriesDataset, horizontal }
}

// Shallow-merges payload options over component defaults, merging `scales` and
// `plugins` one level deep (as the Chart.js renderers did).
export function mergeOptions(defaults: Obj, overrides: Obj | undefined): Obj {
  if (!overrides) return { ...defaults, plugins: { ...obj(defaults.plugins) }, scales: { ...obj(defaults.scales) } }
  return {
    ...defaults,
    ...overrides,
    scales: { ...obj(defaults.scales), ...obj(overrides.scales) },
    plugins: { ...obj(defaults.plugins), ...obj(overrides.plugins) },
  }
}
