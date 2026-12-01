import { useCallback, useRef, useState } from 'react'
import { Portal } from '../Portal'
import { safeHref } from '../safeUrl'
import { buildCartesian, mergeOptions } from './cartesian'
import { GRID_COLOR, PALETTE, barItemLayout, isObj, useEChart, type EChartsType, type Obj } from './chartSetup'

interface BarItem {
  label: string
  value: number
}

type DatalinkItem = string | { url: string; text?: string }

interface BarChartData {
  items?: BarItem[]
  labels?: string[]
  datasets?: Array<Record<string, unknown> & { datalinks?: DatalinkItem[][] }>
  options?: Record<string, unknown>
}

function normalizeLink(item: DatalinkItem): { url: string; text: string } {
  if (typeof item === 'string') return { url: item, text: item }
  return { url: item.url, text: item.text || item.url }
}

function PrListLightbox({ title, links, onClose }: { title: string; links: DatalinkItem[]; onClose: () => void }) {
  return (
    <Portal>
    <div className="lightbox-overlay" onClick={onClose}>
      <div className="lightbox-content" onClick={(e) => e.stopPropagation()}>
        <button className="lightbox-close" onClick={onClose}>&times;</button>
        <h3>{title}</h3>
        <ul className="pr-list">
          {links.map((item, i) => {
            const { url, text } = normalizeLink(item)
            return (
              <li key={i}>
                <a href={safeHref(url)} target="_blank" rel="noopener noreferrer">{text}</a>
              </li>
            )
          })}
        </ul>
      </div>
    </div>
    </Portal>
  )
}

const LABEL_FONT = { size: 12, weight: 'bold' as const }
const LABEL_DARK = '#151515'
const LABEL_LIGHT = '#ffffff'

function parseColor(color: unknown): [number, number, number] | null {
  if (typeof color !== 'string') return null
  const c = color.trim()
  const hex = c.match(/^#([0-9a-f]{3,8})$/i)?.[1]
  if (hex) {
    const full = hex.length <= 4 ? hex.split('').map((h) => h + h).join('') : hex
    return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16)) as [number, number, number]
  }
  const rgb = c.match(/^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i)
  if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])]
  return null
}

function contrastText(color: unknown): string {
  const rgb = parseColor(color)
  if (!rgb) return LABEL_LIGHT
  const [r, g, b] = rgb.map((v) => {
    const s = v / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }) as [number, number, number]
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.4 ? LABEL_DARK : LABEL_LIGHT
}

type LabelPlacement = 'in' | 'out' | 'hide'

const DEFAULT_OPTIONS: Obj = {
  plugins: {
    legend: { display: false },
    tooltip: { mode: 'index', intersect: false },
  },
  scales: {
    x: { grid: { display: false } },
    y: { beginAtZero: true, grid: { color: GRID_COLOR } },
  },
  interaction: { mode: 'nearest', axis: 'x', intersect: false },
}

const pickColor = (c: unknown, i: number): unknown => (Array.isArray(c) ? c[i % c.length] : c)

function totalOf(datasets: Obj[]): number {
  return datasets.reduce(
    (sum, ds) => sum + ((ds.data as number[]) || []).reduce((s: number, v: number) => s + (Number(v) || 0), 0),
    0,
  )
}

export default function BarChart({ data }: { data: BarChartData }) {
  const [prList, setPrList] = useState<{ title: string; links: DatalinkItem[] } | null>(null)
  const placementsRef = useRef(new Map<string, LabelPlacement>())
  const layoutRef = useRef<{ seriesDataset: number[]; horizontal: boolean; stacked: boolean; labels: boolean }>({
    seriesDataset: [],
    horizontal: false,
    stacked: false,
    labels: false,
  })

  const openPrListLightbox = useCallback((categoryLabel: string, links: DatalinkItem[]) => {
    if (links.length > 0) setPrList({ title: categoryLabel, links })
  }, [])

  const datasets = (data.datasets || []) as Obj[]
  const labels = data.labels || []
  const hasDatalinks = datasets.some((ds) => Array.isArray(ds.datalinks))

  const ref = useEChart(
    (size) => {
      if (data.items) return null
      const options = mergeOptions(DEFAULT_OPTIONS, data.options)
      const plugins = options.plugins as Obj
      const userLegend = isObj(data.options?.plugins) ? (data.options.plugins as Obj).legend : undefined
      if (!isObj(userLegend) || !userLegend.display) {
        plugins.legend = { ...(isObj(plugins.legend) ? plugins.legend : {}), display: false }
      }
      const horizontal = options.indexAxis === 'y'
      const scales = (options.scales || {}) as Record<string, Obj | undefined>
      const stacked = !!(scales.x?.stacked || scales.y?.stacked)
      const userLabels = isObj(plugins.datalabels) ? (plugins.datalabels as Obj) : null
      const labelsOn = userLabels?.display !== false
      const labelFont = isObj(userLabels?.font) ? (userLabels!.font as Obj) : {}
      const labelSize = Number(labelFont.size) || LABEL_FONT.size
      const labelColor = typeof userLabels?.color === 'string' ? userLabels.color : null

      const total = horizontal ? totalOf(datasets) : 0
      const result = buildCartesian('bar', labels, datasets, options, size, {
        tooltipLabel:
          horizontal && total > 0
            ? ({ value }) => {
                const count = Number(value) || 0
                return `${count} issues (${((count / total) * 100).toFixed(1)}%)`
              }
            : undefined,
        categoryLabel: horizontal ? (label) => (label ? label.replace(/\s*\(.*?\)/, '') : label) : undefined,
        barLabel: labelsOn
          ? (di, j, v) => {
              if (v === null || v === undefined || v === 0) return { show: false }
              const placement = placementsRef.current.get(`${di}:${j}`) ?? (stacked ? 'hide' : 'out')
              if (placement === 'hide') return { show: false }
              const pointLabels = datasets[di]?.pointLabels
              const pointLabel = Array.isArray(pointLabels) && typeof pointLabels[j] === 'string' ? pointLabels[j] as string : null
              const common = { show: true, fontSize: labelSize, fontWeight: 'bold', ...(pointLabel !== null ? { formatter: () => pointLabel } : {}) }
              if (placement === 'in') {
                const ds = datasets[di]!
                const bg = pickColor(ds.backgroundColor, j) ?? PALETTE[di % PALETTE.length]
                return { ...common, position: 'inside', color: labelColor ?? contrastText(bg) }
              }
              const negative = Number(v) < 0
              const position = horizontal ? (negative ? 'left' : 'right') : negative ? 'bottom' : 'top'
              return { ...common, position, distance: 4, color: labelColor ?? LABEL_DARK }
            }
          : undefined,
      })
      for (const [si, s] of (result.option.series as Obj[]).entries()) {
        if (result.seriesDataset[si]! >= 0) s.cursor = hasDatalinks ? 'pointer' : 'default'
      }
      layoutRef.current = { seriesDataset: result.seriesDataset, horizontal, stacked, labels: labelsOn }
      return result.option
    },
    (chart: EChartsType) => {
      const zr = chart.getZr()
      const onClick = (e: { offsetX: number; offsetY: number; event?: Event }) => {
        if (!hasDatalinks || !chart.containPixel('grid', [e.offsetX, e.offsetY])) return
        const hit = nearestBar(chart, e.offsetX, e.offsetY)
        if (!hit) return
        const categoryLabel = labels[hit.dataIndex] != null ? String(labels[hit.dataIndex]) : ''
        const datalinks = datasets[hit.datasetIndex]?.datalinks
        const row = Array.isArray(datalinks) ? (datalinks as DatalinkItem[][])[hit.dataIndex] : undefined
        openPrListLightbox(categoryLabel, Array.isArray(row) ? row.filter(Boolean) : [])
        e.event?.stopPropagation()
      }
      zr.on('click', onClick)
      return () => zr.off('click', onClick)
    },
    [data, openPrListLightbox],
    (chart, reapply) => {
      const { seriesDataset, horizontal, stacked, labels: labelsOn } = layoutRef.current
      if (!labelsOn) return
      const next = new Map<string, LabelPlacement>()
      seriesDataset.forEach((di, si) => {
        if (di < 0) return
        const values = (datasets[di]!.data as unknown[]) || []
        values.forEach((v, j) => {
          const layout = barItemLayout(chart, si, j)
          if (!layout) return
          const length = horizontal ? Math.abs(layout.width) : Math.abs(layout.height)
          const thickness = horizontal ? Math.abs(layout.height) : Math.abs(layout.width)
          const text = String(v ?? '')
          const textLength = horizontal ? text.length * 7.5 + 8 : LABEL_FONT.size + 6
          const textThickness = horizontal ? LABEL_FONT.size + 2 : text.length * 7.5
          const fits = length >= textLength && thickness >= textThickness
          next.set(`${di}:${j}`, fits ? 'in' : stacked ? 'hide' : 'out')
        })
      })
      const prev = placementsRef.current
      const changed = next.size !== prev.size || [...next].some(([k, v]) => prev.get(k) !== v)
      if (!changed) return
      placementsRef.current = next
      reapply()
    },
  )

  function nearestBar(chart: EChartsType, x: number, y: number): { datasetIndex: number; dataIndex: number } | null {
    const { seriesDataset, horizontal } = layoutRef.current
    const selected = ((chart.getOption().legend as Obj[] | undefined)?.[0]?.selected ?? {}) as Record<string, boolean>
    let best: { datasetIndex: number; dataIndex: number; dist: number } | null = null
    seriesDataset.forEach((di, si) => {
      if (di < 0) return
      const name = datasets[di]!.label
      if (name != null && selected[String(name)] === false) return
      const count = ((datasets[di]!.data as unknown[]) || []).length
      for (let j = 0; j < count; j++) {
        const l = barItemLayout(chart, si, j)
        if (!l) continue
        const center = horizontal ? l.y + l.height / 2 : l.x + l.width / 2
        const dist = Math.abs(center - (horizontal ? y : x))
        if (!best || dist < best.dist) best = { datasetIndex: di, dataIndex: j, dist }
      }
    })
    return best
  }

  if (data.items) {
    const items = data.items
    const maxValue = Math.max(...items.map((item) => item.value))
    return (
      <div className="bar-chart">
        {items.map((item, i) => {
          const percentage = (item.value / maxValue) * 100
          return (
            <div className="bar-item" key={i}>
              <div className="bar-label">{item.label}</div>
              <div className="bar-container">
                <div className="bar-fill" style={{ width: `${percentage}%` }}>
                  {item.value}
                </div>
              </div>
            </div>
          )
        })}
      </div>
    )
  }

  return (
    <>
      <div className="bar-diagram" ref={ref} />
      {prList && (
        <PrListLightbox
          title={prList.title}
          links={prList.links}
          onClose={() => setPrList(null)}
        />
      )}
    </>
  )
}

export { BarChart }
