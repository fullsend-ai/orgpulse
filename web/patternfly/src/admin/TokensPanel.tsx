import { useCallback, useEffect, useState } from 'react'
import { adminApi, AuthError } from './api'
import { useAdmin } from './AdminContext'

interface WorkflowToken {
  key: string
  description?: string
  created_at?: string
  updated_at?: string
}

function TokenForm({ token, onDone, onCancel }: { token?: WorkflowToken; onDone: () => void; onCancel: () => void }) {
  const { toast } = useAdmin()
  const [key, setKey] = useState(token?.key ?? '')
  const [description, setDescription] = useState(token?.description ?? '')
  const [value, setValue] = useState('')
  const [saving, setSaving] = useState(false)

  const save = async () => {
    if (!token && (!key.trim() || !value)) {
      toast('A key and token value are required', 'error')
      return
    }
    setSaving(true)
    try {
      const body = { key: key.trim(), description: description.trim(), token: value }
      await adminApi(token ? 'PUT' : 'POST', token ? `/api/v1/workflow-tokens/${encodeURIComponent(token.key)}` : '/api/v1/workflow-tokens', body)
      toast(token ? 'Token updated' : 'Token created', 'success')
      onDone()
    } catch (e) {
      if (e instanceof AuthError) return
      toast(e instanceof Error ? e.message : 'Failed to save token', 'error')
    } finally {
      setSaving(false)
    }
  }

  return <div>
    <h3 className="adm-modal-title">{token ? 'Update Workflow Token' : 'Create Workflow Token'}</h3>
    <p className="adm-modal-text">Token values are stored securely and cannot be viewed after saving.</p>
    <label className="adm-label">Key</label>
    <input className="adm-input" value={key} disabled={!!token} onChange={e => setKey(e.target.value)} placeholder="service-token" autoFocus />
    <label className="adm-label">Description</label>
    <input className="adm-input" value={description} onChange={e => setDescription(e.target.value)} placeholder="Optional description" />
    <label className="adm-label">Bearer token {token && '(leave blank to keep current value)'}</label>
    <input className="adm-input" type="password" value={value} onChange={e => setValue(e.target.value)} autoComplete="new-password" />
    <div className="adm-modal-actions">
      <button className="adm-btn adm-btn--ghost" disabled={saving} onClick={onCancel}>Cancel</button>
      <button className="adm-btn adm-btn--primary" disabled={saving} onClick={() => void save()}>{saving ? 'Saving...' : 'Save'}</button>
    </div>
  </div>
}

export default function TokensPanel() {
  const { toast, openModal, closeModal, confirm } = useAdmin()
  const [items, setItems] = useState<WorkflowToken[]>([])
  const load = useCallback(async () => {
    try {
      setItems(await adminApi<WorkflowToken[]>('GET', '/api/v1/workflow-tokens'))
    } catch (e) {
      if (!(e instanceof AuthError)) toast(e instanceof Error ? e.message : 'Failed to load tokens', 'error')
    }
  }, [toast])
  useEffect(() => { void load() }, [load])
  const form = (token?: WorkflowToken) => openModal(<TokenForm token={token} onDone={() => { closeModal(); void load() }} onCancel={closeModal} />)
  const remove = (token: WorkflowToken) => confirm(`Delete token "${token.key}"? Workflows that reference it will fail.`, async () => {
    try {
      await adminApi('DELETE', `/api/v1/workflow-tokens/${encodeURIComponent(token.key)}`)
      toast('Token deleted', 'success'); void load()
    } catch (e) {
      if (!(e instanceof AuthError)) toast(e instanceof Error ? e.message : 'Delete failed', 'error')
    }
  })
  return <div>
    <div className="adm-toolbar"><h2>Tokens</h2><button className="adm-btn adm-btn--primary" onClick={() => form()}>+ Create Token</button></div>
    <div className="adm-info-box">Use <code>@token-key</code> as a workflow’s <code>pullJSONBearerToken</code>. Token values are never returned by the API.</div>
    {items.length === 0 ? <div className="adm-empty">No workflow tokens found.</div> : <table className="adm-table"><thead><tr><th>Key</th><th>Description</th><th>Updated</th><th>Actions</th></tr></thead><tbody>
      {items.map(token => <tr key={token.key}><td>{token.key}</td><td>{token.description || '—'}</td><td>{token.updated_at || token.created_at || '—'}</td><td className="adm-actions"><button className="adm-icon-btn" title="Update" onClick={() => form(token)}>&#9998;</button><button className="adm-icon-btn danger" title="Delete" onClick={() => remove(token)}>&#128465;</button></td></tr>)}
    </tbody></table>}
  </div>
}
