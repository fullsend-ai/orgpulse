import { useMemo } from 'react'
import { escapeHtml, TOOLTIP_STYLE, useEChart, type EChartsCoreOption } from './chartSetup'

interface TimelineEvent {
  label: string
  description: string
  date: number
  color: string
}

interface TimelineData {
  items?: unknown
  events?: unknown
}

interface RenderParams {
  dataIndex: number
  coordSys: { x: number; y: number; width: number; height: number }
}

interface RenderAPI {
  coord(value: number[]): number[]
  value(dimension: number): unknown
}

const DAY = 24 * 60 * 60 * 1000
const DEFAULT_COLORS = ['#0066cc', '#3e8635', '#f0ab00', '#a30000', '#6753ac', '#009596']

function parseDate(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.abs(value) < 100_000_000_000 ? value * 1000 : value
  }
  if (typeof value !== 'string' || !value.trim()) return null
  const parsed = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00Z` : value)
  return Number.isFinite(parsed) ? parsed : null
}

function parseEvents(data: TimelineData | unknown): TimelineEvent[] {
  const source = Array.isArray(data)
    ? data
    : Array.isArray((data as TimelineData | null)?.items)
      ? (data as TimelineData).items as unknown[]
      : Array.isArray((data as TimelineData | null)?.events)
        ? (data as TimelineData).events as unknown[]
        : []
  return source.flatMap((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return []
    const row = item as Record<string, unknown>
    const date = parseDate(row.date)
    if (typeof row.label !== 'string' || date === null) return []
    return [{
      label: row.label,
      description: typeof row.description === 'string' ? row.description : '',
      date,
      color: typeof row.color === 'string' && row.color.trim() ? row.color : DEFAULT_COLORS[index % DEFAULT_COLORS.length]!,
    }]
  }).sort((a, b) => a.date - b.date)
}

function formatDate(value: number): string {
  return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' }).format(new Date(value))
}

function distanceLabel(date: number, today: number): string {
  const toUTCDay = (value: number) => {
    const d = new Date(value)
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())
  }
  const days = Math.round((toUTCDay(date) - toUTCDay(today)) / DAY)
  if (days === 0) return 'Today'
  return days > 0 ? `+${days} days` : `${Math.abs(days)} days ago`
}

function weeklyTicks(minimum: number, maximum: number): number[] {
  const start = new Date(minimum)
  const offset = (start.getUTCDay() + 6) % 7
  const first = Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate() - offset)
  const ticks: number[] = []
  for (let tick = first; tick <= maximum; tick += 7 * DAY) ticks.push(tick)
  return ticks
}

function wrap(text: string, length: number, limit: number): string {
  const words = text.trim().split(/\s+/)
  const lines: string[] = []
  let line = ''
  for (const word of words) {
    const next = line ? `${line} ${word}` : word
    if (next.length > length && line) {
      lines.push(line)
      line = word
      if (lines.length === limit - 1) break
    } else {
      line = next
    }
  }
  if (line && lines.length < limit) lines.push(line)
  const omitted = words.join(' ').length > lines.join(' ').length
  return `${lines.join('\n')}${omitted ? '…' : ''}`
}

function shade(color: string, amount: number): string {
  const hex = color.trim().replace(/^#/, '')
  const normalized = hex.length === 3 ? hex.split('').map(part => part + part).join('') : hex
  if (!/^[0-9a-f]{6}$/i.test(normalized)) return color
  const channels = [0, 2, 4].map(offset => Math.round(Math.max(0, Math.min(255, parseInt(normalized.slice(offset, offset + 2), 16) * (1 + amount)))))
  return `rgb(${channels.join(', ')})`
}

function cardFill(color: string) {
  return {
    type: 'linear' as const,
    x: 0,
    y: 0,
    x2: 1,
    y2: 1,
    colorStops: [
      { offset: 0, color: shade(color, -0.18) },
      { offset: 1, color: shade(color, -0.48) },
    ],
  }
}

export default function TimelineDiagram({ data }: { data: TimelineData }) {
  const events = useMemo(() => parseEvents(data), [data])
  const now = useMemo(() => Date.now(), [])
  const ref = useEChart(
    () => {
      if (events.length === 0) return null
      const minimum = Math.min(now, ...events.map(event => event.date))
      const maximum = Math.max(now, ...events.map(event => event.date))
      const padding = Math.max(14 * DAY, (maximum - minimum) * 0.16)
      const initialRangeStart = now
      const initialRangeEnd = now + 90 * DAY
      const items = events.map((event, index) => ({ value: [event.date, 0, index], event, lane: index % 2 }))
      const axisTicks = weeklyTicks(minimum - padding, maximum + padding)
      const gridTop = 128
      const gridBottom = 128
      const option: EChartsCoreOption = {
        // The axis and custom series are redrawn for every data-zoom update.
        // Interpolating those updates leaves wheel and drag input behind the pointer.
        animation: false,
        animationDurationUpdate: 0,
        grid: { top: gridTop, right: 28, bottom: gridBottom, left: 28 },
        tooltip: {
          ...TOOLTIP_STYLE,
          trigger: 'item',
          formatter: (params: unknown) => {
            const event = (params as { data?: { event?: TimelineEvent } }).data?.event
            if (!event) return ''
            const description = event.description ? `<br/>${escapeHtml(event.description)}` : ''
            return `<strong>${escapeHtml(event.label)}</strong><br/>${formatDate(event.date)}${description}`
          },
        },
        xAxis: {
          type: 'time',
          min: minimum - padding,
          max: maximum + padding,
          axisLine: { onZero: true, lineStyle: { color: '#6a6e73', width: 2 } },
          axisTick: { show: false },
          axisLabel: { show: false },
          splitLine: { show: false },
        },
        yAxis: { type: 'value', min: -1, max: 1, show: false },
        dataZoom: [{
          type: 'inside',
          xAxisIndex: 0,
          zoomOnMouseWheel: true,
          moveOnMouseMove: true,
          moveOnMouseWheel: false,
          throttle: 16,
          filterMode: 'none',
          startValue: initialRangeStart,
          endValue: initialRangeEnd,
        }],
        series: [
          {
            type: 'custom',
            name: 'Dates',
            silent: true,
            z: 1,
            clip: true,
            data: axisTicks.map(date => [date, 0]),
            renderItem: (params: RenderParams, api: RenderAPI) => {
              const date = Number(api.value(0))
              const [x, y] = api.coord([date, 0])
              if (!Number.isFinite(x) || !Number.isFinite(y)) return null
              return {
                type: 'group',
                children: [
                  {
                    type: 'line',
                    shape: { x1: x, y1: params.coordSys.y, x2: x, y2: params.coordSys.y + params.coordSys.height },
                    style: { stroke: '#e7e7e7', lineDash: [4, 4] },
                  },
                  {
                    type: 'text',
                    style: { text: formatDate(date), x, y: y + 8, fill: '#6a6e73', font: '12px RedHatText, sans-serif', align: 'center', verticalAlign: 'top' },
                  },
                ],
              }
            },
          },
          {
            type: 'custom',
            name: 'Milestones',
            z: 4,
            clip: false,
            data: items,
            renderItem: (_params: RenderParams, api: RenderAPI) => {
              const item = items[Number(api.value(2))]
              if (!item) return null
              const event = item.event
              const [x, y] = api.coord([event.date, 0])
              if (!Number.isFinite(x) || !Number.isFinite(y)) return null
              const top = item.lane === 0
              const title = wrap(event.label, 24, 2)
              const description = event.description ? wrap(event.description, 30, 2) : ''
              const titleLines = title.split('\n').length
              const descriptionLines = description ? description.split('\n').length : 0
              const boxWidth = 184
              const boxHeight = description
                ? 28 + titleLines * 15 + descriptionLines * 13 + 9
                : 28 + titleLines * 15 + 8
              const boxX = x - boxWidth / 2
              const boxOffset = 82
              const boxY = top ? y - boxHeight - boxOffset : y + boxOffset
              const connectorY = top ? boxY + boxHeight : boxY
              const distanceY = top ? y - 40 : y + 40
              const dateY = boxY + 10
              const titleY = boxY + 28
              return {
                type: 'group',
                children: [
                  { type: 'line', shape: { x1: x, y1: y, x2: x, y2: connectorY }, style: { stroke: event.color, lineWidth: 1.5 } },
                  { type: 'circle', shape: { cx: x, cy: y, r: 6 }, style: { fill: event.color, stroke: '#fff', lineWidth: 2 } },
                  { type: 'rect', shape: { x: boxX, y: boxY, width: boxWidth, height: boxHeight, r: 8 }, style: { fill: cardFill(event.color), stroke: 'rgba(255,255,255,0.38)', lineWidth: 1, shadowBlur: 12, shadowColor: 'rgba(21,21,21,0.24)', shadowOffsetY: 4 } },
                  { type: 'text', style: { text: formatDate(event.date), x: boxX + 12, y: dateY, fill: 'rgba(255,255,255,0.78)', font: '600 10px RedHatText, sans-serif', verticalAlign: 'top' } },
                  { type: 'text', style: { text: title, x: boxX + 12, y: titleY, fill: '#fff', font: '600 12px RedHatText, sans-serif', lineHeight: 15, verticalAlign: 'top' } },
                  ...(description ? [{ type: 'text', style: { text: description, x: boxX + 12, y: titleY + titleLines * 15, fill: 'rgba(255,255,255,0.86)', font: '11px RedHatText, sans-serif', lineHeight: 13, verticalAlign: 'top' } }] : []),
                  { type: 'text', style: { text: distanceLabel(event.date, now), x, y: distanceY, fill: '#4f5255', font: '600 11px RedHatText, sans-serif', align: 'center', verticalAlign: 'middle', backgroundColor: 'rgba(255,255,255,0.92)', padding: [3, 6], borderRadius: 4 } },
                ],
              }
            },
          },
          {
            type: 'custom',
            name: 'Today',
            silent: true,
            z: 5,
            clip: false,
            animation: true,
            animationDurationUpdate: 0,
            tooltip: { show: false },
            data: [[now, 0]],
            renderItem: (_params: RenderParams, api: RenderAPI) => {
              const [x, y] = api.coord([now, 0])
              if (!Number.isFinite(x)) return null
              return {
                type: 'group',
                children: [
                  {
                    type: 'circle',
                    shape: { cx: x, cy: y, r: 10 },
                    style: { fill: '#ee0000', opacity: 0.5 },
                    keyframeAnimation: {
                      duration: 1600,
                      loop: true,
                      keyframes: [
                        { percent: 0, shape: { r: 10 }, style: { opacity: 0.5 } },
                        { percent: 0.7, shape: { r: 30 }, style: { opacity: 0 } },
                        { percent: 1, shape: { r: 10 }, style: { opacity: 0 } },
                      ],
                    },
                  },
                  { type: 'circle', shape: { cx: x, cy: y, r: 10 }, style: { fill: '#ee0000', stroke: '#fff', lineWidth: 3, shadowBlur: 14, shadowColor: 'rgba(238,0,0,0.6)' } },
                  { type: 'circle', shape: { cx: x - 2, cy: y - 2, r: 2.5 }, style: { fill: 'rgba(255,255,255,0.9)' } },
                  { type: 'text', style: { text: 'You are here', x, y: y - 20, fill: '#c9190b', font: '600 11px RedHatText, sans-serif', align: 'center', verticalAlign: 'bottom' } },
                ],
              }
            },
          },
        ],
      }
      return option
    },
    null,
    [events, now],
  )

  if (events.length === 0) return <div className="diagram-table-empty">No timeline events available.</div>
  return (
    <div className="timeline-diagram">
      <div className="timeline-diagram__chart" ref={ref} />
      <div className="timeline-diagram__hint">Scroll to zoom · Drag to pan</div>
    </div>
  )
}

export { TimelineDiagram }
