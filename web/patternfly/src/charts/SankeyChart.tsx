import { useState } from 'react'
import { PALETTE, TOOLTIP_STYLE, escapeHtml, useEChart, type EChartsType } from './chartSetup'
import { Portal } from '../Portal'
import { safeHref } from '../safeUrl'

interface SankeyDataset {
  label?: string
  data?: Array<{
    from: string
    to: string
    flow: number
    count?: number
  }>
  color?: Record<string, string>
  colorMode?: string
  labels?: Record<string, string>
  priority?: Record<string, number>
  column?: Record<string, number>
  size?: string
  minFlow?: number
  nodeWidth?: number
}

interface SankeyFlow {
  from: string
  to: string
  flow: number
  count?: number
  realFlow?: number
}

const DEFAULT_MIN_FLOW_PERCENT = 2

// Proportionally tiny flows render as hairlines and look broken, so each flow is
// drawn at least minPercent of the total. Tooltips keep the real value.
function applyMinFlow(flows: SankeyFlow[], minPercent: number): SankeyFlow[] {
  if (!(minPercent > 0)) return flows
  const targets = new Set(flows.map((f) => f.to))
  const total = flows.filter((f) => !targets.has(f.from)).reduce((sum, f) => sum + (f.flow || 0), 0)
  const floor = (total * minPercent) / 100
  if (!(floor > 0)) return flows
  return flows.map((f) =>
    f.flow > 0 && f.flow < floor ? { ...f, flow: floor, realFlow: f.flow } : f,
  )
}

interface ExtraConfig {
  location: string
  label?: string
  elements?: Record<string, Array<{ title: string; url?: string }>>
}

interface SankeyData {
  datasets?: SankeyDataset[]
  extra?: {
    config?: ExtraConfig[]
  } | null
}

interface ExtraListState {
  title: string
  items: Array<{ title: string; url?: string }>
}

export default function SankeyChart({ data }: { data: SankeyData }) {
  const [extraList, setExtraList] = useState<ExtraListState | null>(null)

  const extra = data.extra || null
  const inDiagramCfg = extra?.config?.find(
    (c) => c.location === 'inDiagram',
  ) as ExtraConfig | undefined
  const elements = inDiagramCfg?.elements

  const ref = useEChart(
    () => {
      const datasets = data.datasets || []
      if (datasets.length === 0) return null
      const dataset = datasets[0]!
      const colors = dataset.color || {}
      const nodeLabels = dataset.labels || {}
      const priority = dataset.priority || {}
      const column = dataset.column || {}
      const flows = applyMinFlow(dataset.data || [], dataset.minFlow ?? DEFAULT_MIN_FLOW_PERCENT)

      const order: string[] = []
      const sources = new Set<string>()
      for (const f of flows) {
        sources.add(f.from)
        if (!order.includes(f.from)) order.push(f.from)
        if (!order.includes(f.to)) order.push(f.to)
      }
      const rank = (key: string) => priority[key] ?? Number.MAX_SAFE_INTEGER
      // With layoutIterations: 0 ECharts keeps the given node order per column.
      const keys = [...order].sort((a, b) => rank(a) - rank(b) || order.indexOf(a) - order.indexOf(b))
      const hasColumns = keys.every((k) => column[k] != null)

      const nodes = keys.map((key, i) => ({
        name: key,
        depth: hasColumns ? column[key] : undefined,
        itemStyle: { color: colors[key] || (sources.has(key) ? '#3498db' : '#2ecc71') || PALETTE[i % PALETTE.length] },
        label: { position: sources.has(key) ? 'right' : 'left' },
      }))
      const lineColor = dataset.colorMode === 'from' ? 'source' : dataset.colorMode === 'to' ? 'target' : 'gradient'

      return {
        textStyle: { fontFamily: 'inherit' },
        tooltip: {
          ...TOOLTIP_STYLE,
          trigger: 'item',
          formatter: (p: { dataType?: string; data: SankeyFlow & { source: string; target: string }; name: string }) => {
            if (p.dataType !== 'edge') return escapeHtml(nodeLabels[p.name] || p.name)
            const item = p.data
            const from = nodeLabels[item.from] || item.from
            const to = nodeLabels[item.to] || item.to
            const flow = item.realFlow ?? item.flow
            const count = item.count != null ? `${item.count} PRs (${flow}%)` : `${flow}%`
            return escapeHtml(`${from} → ${to}: ${count}`)
          },
        },
        series: [
          {
            type: 'sankey',
            name: dataset.label || 'Flow',
            left: 10,
            right: 10,
            // Keep labels of thin nodes at the top or bottom edge from being clipped.
            top: 10,
            bottom: 10,
            nodeWidth: dataset.nodeWidth ?? 10,
            nodeGap: 10,
            layoutIterations: 0,
            draggable: false,
            cursor: elements ? 'pointer' : 'default',
            emphasis: { focus: 'none', lineStyle: { opacity: 0.8 } },
            label: {
              color: '#151515',
              fontSize: 12,
              formatter: (p: { name: string }) => nodeLabels[p.name] || p.name,
            },
            lineStyle: { color: lineColor, opacity: 0.5, curveness: 0.5 },
            data: nodes,
            links: flows.map((f) => ({ ...f, source: f.from, target: f.to, value: f.flow })),
          },
        ],
      }
    },
    (chart: EChartsType) => {
      if (!elements) return
      const keyOf = (p: { dataType?: string; data?: unknown }) => {
        if (p.dataType !== 'edge') return null
        const item = p.data as SankeyFlow
        return `${item.from}→${item.to}`
      }
      const onClick = (p: { dataType?: string; data?: unknown; event?: { event?: Event } }) => {
        const flowKey = keyOf(p)
        p.event?.event?.stopPropagation()
        if (flowKey && elements[flowKey]) setExtraList({ title: flowKey, items: elements[flowKey]! })
      }
      const onOver = (p: { dataType?: string; data?: unknown; event?: { target?: unknown } }) => {
        const flowKey = keyOf(p)
        const target = p.event?.target as { cursor?: string } | undefined
        if (target) target.cursor = flowKey && elements[flowKey] ? 'pointer' : 'default'
      }
      chart.on('click', onClick)
      chart.on('mouseover', onOver)
      return () => {
        chart.off('click', onClick)
        chart.off('mouseover', onOver)
      }
    },
    [data, elements],
  )

  return (
    <>
      <div className="sankey-diagram" ref={ref} />
      {extraList && (
        <Portal>
        <div className="lightbox-overlay" onClick={() => setExtraList(null)}>
          <div className="lightbox-content" onClick={(e) => e.stopPropagation()}>
            <button className="lightbox-close" onClick={() => setExtraList(null)}>&times;</button>
            <h3>{extraList.title}</h3>
            <ul className="pr-list">
              {extraList.items.map((item, i) => (
                <li key={i}>
                  {safeHref(item.url) ? (
                    <a href={safeHref(item.url)} target="_blank" rel="noopener noreferrer">{item.title}</a>
                  ) : (
                    item.title
                  )}
                </li>
              ))}
            </ul>
          </div>
        </div>
        </Portal>
      )}
    </>
  )
}

export { SankeyChart }
