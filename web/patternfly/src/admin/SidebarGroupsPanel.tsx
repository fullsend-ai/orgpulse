import { useEffect, useState } from 'react'
import { adminApi, AuthError } from './api'
import { useAdmin } from './AdminContext'

interface GroupRow {
  id: string
  label: string
}

export default function SidebarGroupsPanel() {
  const { toast } = useAdmin()
  const [rows, setRows] = useState<GroupRow[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    adminApi<Record<string, string>>('GET', '/api/v1/sidebar-groups')
      .then(groups => setRows(Object.entries(groups).map(([id, label]) => ({ id, label }))))
      .catch(error => {
        if (!(error instanceof AuthError)) toast(error instanceof Error ? error.message : 'Failed to load sidebar groups', 'error')
      })
      .finally(() => setLoading(false))
  }, [toast])

  const save = async () => {
    const groups: Record<string, string> = {}
    for (const row of rows) {
      const id = row.id.trim()
      const label = row.label.trim()
      if (!id && !label) continue
      if (!id || !label) {
        toast('Each sidebar group needs an ID and label', 'error')
        return
      }
      if (groups[id]) {
        toast(`Duplicate sidebar group ID: ${id}`, 'error')
        return
      }
      groups[id] = label
    }
    setSaving(true)
    try {
      await adminApi('PUT', '/api/v1/sidebar-groups', groups)
      toast('Sidebar groups saved', 'success')
    } catch (error) {
      if (!(error instanceof AuthError)) toast(error instanceof Error ? error.message : 'Failed to save sidebar groups', 'error')
    } finally {
      setSaving(false)
    }
  }

  if (loading) return <div className="adm-loader"><div className="diagram-card__spinner" /></div>

  return (
    <div>
      <p className="adm-modal-text">Match dashboard config <code>groupID</code> values to labels shown as collapsible sidebar subsections.</p>
      {rows.map((row, index) => (
        <div className="adm-kv-row" key={index}>
          <input className="adm-input" aria-label="Group ID" placeholder="Group ID" value={row.id} onChange={event => {
            const next = [...rows]
            next[index] = { ...row, id: event.target.value }
            setRows(next)
          }} />
          <input className="adm-input" aria-label="Group label" placeholder="Group label" value={row.label} onChange={event => {
            const next = [...rows]
            next[index] = { ...row, label: event.target.value }
            setRows(next)
          }} />
          <button className="adm-btn adm-btn--danger adm-btn--sm" onClick={() => setRows(rows.filter((_, rowIndex) => rowIndex !== index))}>Remove</button>
        </div>
      ))}
      <div className="adm-toolbar">
        <button className="adm-btn adm-btn--ghost" onClick={() => setRows([...rows, { id: '', label: '' }])}>Add group</button>
        <button className="adm-btn adm-btn--primary" disabled={saving} onClick={() => void save()}>{saving ? 'Saving…' : 'Save groups'}</button>
      </div>
    </div>
  )
}
