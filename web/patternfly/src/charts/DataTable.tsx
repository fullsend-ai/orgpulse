import { Fragment, useEffect, useMemo, useState } from 'react'
import { isDeepLink } from './deepLink'

interface TableData {
  columns?: string[]
  rows?: Record<string, unknown>[]
  fullRepoNames?: boolean
}

interface TableSort {
  columns: string[]
  column?: string
  direction?: 'asc' | 'desc'
}

type CellFormat = 'emphasis' | 'muted' | 'success' | 'warning' | 'danger'
type KnotState = 'complete' | 'current' | 'upcoming'

interface CellLine {
  text?: unknown
  format?: CellFormat
}

interface ProgressCell {
  value?: unknown
  max?: unknown
  label?: unknown
  detail?: unknown
}

interface Knot {
  state: KnotState
  tooltip: string
}

function isCellFormat(value: unknown): value is CellFormat {
  return value === 'emphasis' || value === 'muted' || value === 'success' || value === 'warning' || value === 'danger'
}

function cellLink(raw: unknown): string | null {
  if (typeof raw !== 'object' || raw === null) return null
  const href = (raw as { href?: unknown }).href
  if (typeof href !== 'string') return null
  try {
    const url = new URL(href)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null
  } catch {
    return null
  }
}

function cellDeepLink(raw: unknown): string | null {
  if (typeof raw !== 'object' || raw === null) return null
  const href = (raw as { deepLink?: unknown }).deepLink
  return isDeepLink(href) ? href : null
}

function cellLines(raw: unknown): Array<{ text: string; format?: CellFormat }> {
  if (typeof raw === 'object' && raw !== null) {
    const value = raw as { display?: unknown; lines?: unknown }
    if (Array.isArray(value.lines)) {
      return value.lines.map((line) => {
        if (typeof line === 'object' && line !== null) {
          const item = line as CellLine
          return { text: String(item.text ?? ''), ...(isCellFormat(item.format) ? { format: item.format } : {}) }
        }
        return { text: String(line ?? '') }
      })
    }
    raw = value.display ?? ''
  }
  return String(raw ?? '').split(/\r?\n/).map(text => ({ text }))
}

function knotStateLabel(state: KnotState): string {
  return state === 'complete' ? 'Completed' : state === 'current' ? 'Current phase' : 'Upcoming'
}

function knotStates(raw: unknown): Knot[] | null {
  if (typeof raw !== 'object' || raw === null) return null
  const knots = (raw as { knots?: unknown }).knots
  if (!Array.isArray(knots) || knots.length === 0) return null
  return knots.map((knot) => {
    const value: { state?: unknown; tooltip?: unknown } = typeof knot === 'object' && knot !== null ? knot as { state?: unknown; tooltip?: unknown } : { state: knot }
    const state = value.state === 'complete' || value.state === 'current' || value.state === 'upcoming' ? value.state : 'upcoming'
    return { state, tooltip: typeof value.tooltip === 'string' && value.tooltip.trim() ? value.tooltip : knotStateLabel(state) }
  })
}

function cellProgress(raw: unknown): { value: number; max: number; label: string; detail: string } | null {
  if (typeof raw !== 'object' || raw === null) return null
  const progress = (raw as { progress?: unknown }).progress
  if (typeof progress !== 'object' || progress === null || Array.isArray(progress)) return null
  const value = progress as ProgressCell
  const current = Number(value.value)
  const max = Number(value.max)
  if (!Number.isFinite(current) || !Number.isFinite(max) || max <= 0) return null
  return {
    value: Math.max(0, Math.min(current, max)),
    max,
    label: String(value.label ?? ''),
    detail: String(value.detail ?? ''),
  }
}

function cellSortValue(raw: unknown): number | string {
  const progress = cellProgress(raw)
  if (progress) return progress.value
  if (typeof raw === 'number') return raw
  const knots = knotStates(raw)
  if (knots) {
    const current = knots.findIndex(knot => knot.state === 'current')
    return current >= 0 ? current : knots.filter(knot => knot.state === 'complete').length
  }
  return cellLines(raw).map(line => line.text).join(' ')
}

function PhaseKnots({ knots }: { knots: Knot[] }) {
  return (
    <span className="diagram-table-knots" role="img" aria-label={`Phase progress: ${knots.map(knot => knot.tooltip).join(', ')}`}>
      {knots.map((knot, index) => (
        <Fragment key={index}>
          {index > 0 && (
            <span aria-hidden="true" className={`diagram-table-knots__line diagram-table-knots__line--${knot.state === 'upcoming' ? 'upcoming' : knots[index - 1]!.state === 'complete' ? 'complete' : 'current'}`} />
          )}
          <span aria-hidden="true" className={`diagram-table-knots__dot diagram-table-knots__dot--${knot.state}`} title={knot.tooltip} />
        </Fragment>
      ))}
    </span>
  )
}

function CellProgress({ progress }: { progress: { value: number; max: number; label: string; detail: string } }) {
  const percent = Math.round((progress.value / progress.max) * 100)
  return (
    <span className="diagram-table-progress" role="progressbar" aria-label={`${progress.label}: ${progress.detail || `${percent}%`}`} aria-valuemin={0} aria-valuemax={progress.max} aria-valuenow={progress.value}>
      {progress.label && <span className="diagram-table-progress__label">{progress.label}</span>}
      {progress.detail && <span className="diagram-table-progress__detail">{progress.detail}</span>}
      <span className="diagram-table-progress__track"><span className="diagram-table-progress__fill" style={{ width: `${percent}%` }} /></span>
    </span>
  )
}

export function DataTable({ data, onDeepLink, sort }: { data: TableData; onDeepLink?: (href: string) => void; sort?: TableSort }) {
  const columns = data.columns || []
  const rows = data.rows || []
  const [sortColumn, setSortColumn] = useState(sort?.column || '')
  const [sortDirection, setSortDirection] = useState<TableSort['direction']>(sort?.direction || 'asc')
  useEffect(() => {
    setSortColumn(sort?.column || '')
    setSortDirection(sort?.direction || 'asc')
  }, [sort?.column, sort?.direction])
  const visibleColumns = useMemo(
    () => columns.filter((col) => !col.startsWith('_')),
    [columns],
  )

  const groupedRows = useMemo(() => {
    const sortedRows = sortColumn && sort?.columns.includes(sortColumn)
      ? [...rows].sort((left, right) => {
        const leftValue = cellSortValue(left[sortColumn] ?? '')
        const rightValue = cellSortValue(right[sortColumn] ?? '')
        const comparison = typeof leftValue === 'number' && typeof rightValue === 'number'
          ? leftValue - rightValue
          : String(leftValue).localeCompare(String(rightValue), undefined, { numeric: true, sensitivity: 'base' })
        return sortDirection === 'asc' ? comparison : -comparison
      })
      : rows
    const groups: Array<{ title: string | null; rows: Record<string, unknown>[] }> = []
    for (const row of sortedRows) {
      const groupValue = row._group
      const title = typeof groupValue === 'string' && groupValue.trim() ? groupValue : null
      const currentGroup = groups[groups.length - 1]
      if (!currentGroup || currentGroup.title !== title) groups.push({ title, rows: [] })
      groups[groups.length - 1]!.rows.push(row)
    }
    return groups
  }, [rows, sort?.columns, sortColumn, sortDirection])

  const toggleSort = (column: string) => {
    if (!sort?.columns.includes(column)) return
    if (sortColumn === column) {
      setSortDirection(direction => direction === 'asc' ? 'desc' : 'asc')
    } else {
      setSortColumn(column)
      setSortDirection('asc')
    }
  }

  if (visibleColumns.length === 0 || rows.length === 0) {
    return (
      <div className="diagram-table-empty">
        No data available for current selection.
      </div>
    )
  }

  return (
    <div className="diagram-table-wrapper">
      <table className="diagram-table">
        <thead>
          <tr>
            {visibleColumns.map((col) => {
              const sortable = sort?.columns.includes(col)
              const activeSort = sortColumn === col
              return (
                <th key={col} data-col={col} aria-sort={activeSort ? (sortDirection === 'asc' ? 'ascending' : 'descending') : undefined}>
                  {sortable ? <button type="button" className="diagram-table-sort" onClick={() => toggleSort(col)}>{col}{activeSort ? ` ${sortDirection === 'asc' ? '▲' : '▼'}` : ''}</button> : col}
                </th>
              )
            })}
          </tr>
        </thead>
        <tbody>
          {groupedRows.map((group, groupIdx) => (
            <Fragment key={`${group.title ?? 'rows'}-${groupIdx}`}>
              {group.title && (
                <tr className="diagram-table-group">
                  <th colSpan={visibleColumns.length} scope="colgroup">{group.title}</th>
                </tr>
              )}
              {group.rows.map((row, rowIdx) => {
                const rowClass = row._rowClass
                  ? String(row._rowClass)
                  : undefined
                return (
                  <tr key={`${groupIdx}-${rowIdx}`} className={rowClass}>
                    {visibleColumns.map((col) => {
                      const raw = row[col] !== undefined ? row[col] : ''
                      const knots = knotStates(raw)
                      if (knots) {
                        return <td key={col} className="diagram-table-cell diagram-table-cell--knots"><PhaseKnots knots={knots} /></td>
                      }
                      const progress = cellProgress(raw)
                      if (progress) {
                        return <td key={col} className="diagram-table-cell diagram-table-cell--progress"><CellProgress progress={progress} /></td>
                      }
                      const lines = cellLines(raw)
                      const val = lines.map(line => line.text).join('\n')

                      const deepLink = cellDeepLink(raw)
                      if (deepLink && onDeepLink) {
                        const rowContext = cellLines(row[visibleColumns[0]] ?? '').map(line => line.text).join(' ')
                        const linkLabel = val || 'View details'
                        return (
                          <td key={col} className="diagram-table-cell">
                            <button
                              type="button"
                              className="diagram-deep-link"
                              aria-label={rowContext && rowContext !== linkLabel ? `${linkLabel}: ${rowContext}` : linkLabel}
                              onClick={() => onDeepLink(deepLink)}
                            >
                              {linkLabel}
                            </button>
                          </td>
                        )
                      }

                      const href = cellLink(raw)
                      if (href) {
                        return (
                          <td key={col} className="diagram-table-cell">
                            <a href={href} target="_blank" rel="noopener noreferrer">
                              {lines.map((line, lineIdx) => (
                                <span key={lineIdx} className={`diagram-table-cell__line${line.format ? ` diagram-table-cell__line--${line.format}` : ''}`}>
                                  {line.text}
                                </span>
                              ))}
                            </a>
                          </td>
                        )
                      }

                      if (
                        col === 'Repository' &&
                        !data.fullRepoNames &&
                        typeof val === 'string' &&
                        val.includes('/')
                      ) {
                        const shortName = val.substring(
                          val.lastIndexOf('/') + 1,
                        )
                        return (
                          <td key={col} className="diagram-table-cell" title={val}>
                            <span className="diagram-table-cell__line">{shortName}</span>
                          </td>
                        )
                      }

                      return (
                        <td key={col} className="diagram-table-cell">
                          {lines.map((line, lineIdx) => (
                            <span key={lineIdx} className={`diagram-table-cell__line${line.format ? ` diagram-table-cell__line--${line.format}` : ''}`}>
                              {line.text}
                            </span>
                          ))}
                        </td>
                      )
                    })}
                  </tr>
                )
              })}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export default DataTable
