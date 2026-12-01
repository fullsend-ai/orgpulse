import { useEffect, useRef } from 'react'
import * as echarts from 'echarts/core'
import { BarChart, LineChart, PieChart, SankeyChart, ScatterChart, CustomChart } from 'echarts/charts'
import {
  GraphicComponent,
  GridComponent,
  DataZoomComponent,
  LegendComponent,
  TitleComponent,
  TooltipComponent,
} from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
import type { EChartsCoreOption, EChartsType } from 'echarts/core'

echarts.use([
  BarChart,
  LineChart,
  PieChart,
  SankeyChart,
  ScatterChart,
  CustomChart,
  GraphicComponent,
  GridComponent,
  DataZoomComponent,
  LegendComponent,
  TitleComponent,
  TooltipComponent,
  CanvasRenderer,
])

export { echarts }
export type { EChartsCoreOption, EChartsType }

export type Obj = Record<string, unknown>

export interface ChartSize {
  width: number
  height: number
}

export const PALETTE = ['#5470c6', '#91cc75', '#fac858', '#ee6666', '#73c0de', '#3ba272', '#fc8452', '#9a60b4', '#ea7ccc']

export const TEXT_COLOR = '#666666'
export const GRID_COLOR = 'rgba(0, 0, 0, 0.1)'

export const TOOLTIP_STYLE = {
  confine: true,
  backgroundColor: 'rgba(0, 0, 0, 0.8)',
  borderWidth: 0,
  padding: [6, 8],
  textStyle: { color: '#ffffff', fontSize: 12 },
  extraCssText: 'border-radius: 6px;',
}

export const STAGE_DOUGHNUT_COLOR_MAP: Record<string, string> = {
  New: '#6753ac',
  Backlog: '#f0ab00',
  Refinement: '#8481dd',
  'To Do': '#009596',
  'In Progress': '#4394e5',
  'In Development': '#ef9234',
  'In Review': '#e4706e',
  Review: '#59b84c',
  'Code Review': '#00b9e4',
  Approved: '#c46100',
  'Stakeholder Acceptance': '#7b2d8e',
  Testing: '#35caed',
  Done: '#3e8635',
  Closed: '#3e8635',
  Resolved: '#3e8635',
  Obsolete: '#6a6e73',
}

export function stageDoughnutFallbackColor(index: number): string {
  const hue = (index * 137.508) % 360
  return `hsl(${Math.round(hue)}, 55%, 55%)`
}

export function formatTime(hours: number): string {
  if (hours >= 48) return `${Math.round((hours / 24) * 10) / 10} days`
  if (hours >= 1) return `${Math.round(hours * 10) / 10} hrs`
  return `${Math.round(hours * 60)} min`
}

export function logAxisLabel(value: unknown): string {
  if (value === 0 || !Number.isFinite(value as number)) return ''
  const v = Number(value)
  if (v >= 10000) return Math.round(v).toLocaleString()
  if (v >= 1000) return String(Math.round(v))
  if (v >= 100) return v % 1 === 0 ? String(v) : v.toFixed(1)
  if (v >= 10) return v.toFixed(1)
  return v.toFixed(2)
}

export const escapeHtml = (text: unknown): string => echarts.format.encodeHTML(String(text ?? ''))

const numberFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 3 })

export function formatNumber(value: unknown): string {
  return typeof value === 'number' && Number.isFinite(value) ? numberFormat.format(value) : String(value ?? '')
}

export function tooltipHtml(title: string | null, lines: string[], footer: string[] = []): string {
  const parts: string[] = []
  if (title) parts.push(`<div style="font-weight:bold;margin-bottom:2px">${escapeHtml(title)}</div>`)
  parts.push(...lines.map(l => `<div>${l}</div>`))
  if (footer.length) parts.push(`<div style="margin-top:4px">${footer.map(escapeHtml).join('<br/>')}</div>`)
  return parts.join('')
}

export function isObj(v: unknown): v is Obj {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

let measureCtx: CanvasRenderingContext2D | null | undefined

function textWidth(text: string, fontSize: number): number {
  if (measureCtx === undefined) measureCtx = typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d')
  if (!measureCtx) return text.length * fontSize * 0.6
  measureCtx.font = `${fontSize}px sans-serif`
  return measureCtx.measureText(text).width
}

export interface LegendMetrics {
  fontSize: number
  itemGap: number
  itemWidth: number
  itemHeight: number
}

// ECharts doesn't reserve space for a wrapping legend, so the plot area is
// sized from an estimate of the legend's rendered extent.
export function legendHeight(names: string[], width: number, m: LegendMetrics): number {
  if (names.length === 0) return 0
  const avail = Math.max(width - 10, 1)
  let rows = 1
  let x = 0
  for (const name of names) {
    const w = m.itemWidth + 5 + textWidth(name, m.fontSize)
    if (x > 0 && x + w > avail) {
      rows++
      x = 0
    }
    x += w + m.itemGap
  }
  const rowH = Math.max(m.itemHeight, m.fontSize + 2)
  return rows * rowH + (rows - 1) * m.itemGap + 10
}

export function legendWidth(names: string[], m: LegendMetrics): number {
  if (names.length === 0) return 0
  return Math.max(...names.map(n => textWidth(n, m.fontSize))) + m.itemWidth + 5 + 10
}

interface ItemLayout {
  x: number
  y: number
  width: number
  height: number
}

// Bar geometry isn't part of the public API; the model accessors have been
// stable across ECharts 5 and 6.
export function barItemLayout(chart: EChartsType, seriesIndex: number, dataIndex: number): ItemLayout | null {
  try {
    const model = (chart as unknown as {
      getModel(): { getSeriesByIndex(i: number): { getData(): { getItemLayout(j: number): ItemLayout | null } } | undefined }
    }).getModel()
    return model.getSeriesByIndex(seriesIndex)?.getData().getItemLayout(dataIndex) ?? null
  } catch {
    return null
  }
}

export function useEChart(
  build: (size: ChartSize) => EChartsCoreOption | null,
  setup: ((chart: EChartsType) => (() => void) | void) | null,
  deps: unknown[],
  onApplied?: (chart: EChartsType, reapply: () => void) => void,
) {
  const containerRef = useRef<HTMLDivElement>(null)
  const chartRef = useRef<EChartsType | null>(null)
  const applyRef = useRef<((notMerge: boolean) => void) | null>(null)
  const cleanupRef = useRef<(() => void) | undefined>(undefined)
  const buildRef = useRef(build)
  const setupRef = useRef(setup)
  const appliedRef = useRef(onApplied)
  buildRef.current = build
  setupRef.current = setup
  appliedRef.current = onApplied

  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const chart = echarts.init(el)
    chartRef.current = chart
    let size = { width: chart.getWidth(), height: chart.getHeight() }
    let depth = 0
    const apply = (notMerge: boolean) => {
      const option = buildRef.current(size)
      if (!option) {
        chart.clear()
        return
      }
      chart.setOption(option, { notMerge })
      if (depth < 2) {
        depth++
        appliedRef.current?.(chart, () => apply(false))
        depth--
      }
    }
    applyRef.current = apply
    apply(true)
    const observer = new ResizeObserver(() => {
      chart.resize()
      const next = { width: chart.getWidth(), height: chart.getHeight() }
      if (next.width === size.width && next.height === size.height) return
      size = next
      apply(false)
    })
    observer.observe(el)
    return () => {
      observer.disconnect()
      cleanupRef.current?.()
      cleanupRef.current = undefined
      applyRef.current = null
      chartRef.current = null
      chart.dispose()
    }
  }, [])

  useEffect(() => {
    const chart = chartRef.current
    const apply = applyRef.current
    if (!chart || !apply) return
    cleanupRef.current?.()
    const cleanup = setupRef.current?.(chart)
    cleanupRef.current = typeof cleanup === 'function' ? cleanup : undefined
    apply(false)
    return () => {
      cleanupRef.current?.()
      cleanupRef.current = undefined
    }
  }, deps)

  return containerRef
}
