import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { adminApi, AuthError, getAdminKey } from './api'
import { useAdmin } from './AdminContext'

// Locks are held by the VS Code extension with a short TTL, so poll to keep lock status current.
const REFRESH_INTERVAL_MS = 15000

interface Workflow {
  id: number
  name: string
  description?: string
  version: number
  has_draft?: boolean
  production_version?: number
  archived?: boolean
  updated_at?: string
  locked: boolean
  locked_session?: string
}

interface WorkflowVersion {
  version: number
  publish_note?: string
  production: boolean
  published_at?: string
}

interface WorkflowImportResponse {
  workflow_id: number
  workflow_name: string
  warnings?: string[]
}

function bundleWorkflowName(bundle: unknown): string | undefined {
  if (!bundle || typeof bundle !== 'object') return undefined
  const workflow = (bundle as { workflow?: unknown }).workflow
  if (!workflow || typeof workflow !== 'object') return undefined
  const name = (workflow as { name?: unknown }).name
  return typeof name === 'string' && name.trim() ? name : undefined
}

function WorkflowImportModal({ onDone, onClose }: { onDone: () => void; onClose: () => void }) {
  const { toast } = useAdmin()
  const fileRef = useRef<HTMLInputElement>(null)
  const [bundle, setBundle] = useState<unknown>(null)
  const [fileName, setFileName] = useState('')
  const [error, setError] = useState('')
  const [importing, setImporting] = useState(false)
  const [result, setResult] = useState<WorkflowImportResponse | null>(null)

  const chooseFile = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    if (!file) return

    setError('')
    setResult(null)
    const reader = new FileReader()
    reader.onload = () => {
      try {
        const parsed: unknown = JSON.parse(reader.result as string)
        if (!bundleWorkflowName(parsed)) throw new Error('This file does not contain a workflow bundle')
        setBundle(parsed)
        setFileName(file.name)
      } catch (e) {
        setBundle(null)
        setFileName('')
        setError(e instanceof Error ? e.message : 'Failed to parse JSON')
      }
    }
    reader.onerror = () => setError('Failed to read the selected file')
    reader.readAsText(file)
    event.target.value = ''
  }

  const importWorkflow = async () => {
    if (!bundle) return
    setImporting(true)
    setError('')
    try {
      const imported = await adminApi<WorkflowImportResponse>('POST', '/api/v1/workflows/import', bundle)
      setResult(imported)
      onDone()
      toast(`Workflow ${imported.workflow_name} imported`, 'success')
    } catch (e) {
      if (e instanceof AuthError) return
      setError(e instanceof Error ? e.message : 'Failed to import workflow')
    } finally {
      setImporting(false)
    }
  }

  return (
    <div>
      <h3 className="adm-modal-title">Import Workflow from JSON</h3>
      {result ? (
        <>
          <div className="adm-info-box">
            Workflow <strong>{result.workflow_name}</strong> was imported successfully.
          </div>
          {result.warnings && result.warnings.length > 0 && (
            <div className="adm-info-box adm-info-box--warning">
              <strong>Import warnings:</strong>
              <ul>
                {result.warnings.map(warning => <li key={warning}>{warning}</li>)}
              </ul>
            </div>
          )}
          <div className="adm-modal-actions">
            <button className="adm-btn adm-btn--primary" onClick={onClose}>Close</button>
          </div>
        </>
      ) : (
        <>
          <p className="adm-modal-text">
            Select an exported workflow bundle. Import creates a new workflow and includes its queries, tests,
            referenced JSON schemas, and stored procedures.
          </p>
          <input
            ref={fileRef}
            type="file"
            accept="application/json,.json"
            style={{ display: 'none' }}
            onChange={chooseFile}
          />
          <div className="adm-file-picker">
            <button className="adm-btn adm-btn--primary" onClick={() => fileRef.current?.click()} disabled={importing}>
              Choose JSON File
            </button>
            {fileName && <span>{fileName}</span>}
          </div>
          {bundle && <p className="adm-modal-text">Ready to import <strong>{bundleWorkflowName(bundle)}</strong>.</p>}
          {error && <div className="adm-info-box adm-info-box--error">{error}</div>}
          <div className="adm-modal-actions">
            <button className="adm-btn adm-btn--ghost" onClick={onClose} disabled={importing}>Cancel</button>
            <button className="adm-btn adm-btn--primary" onClick={() => void importWorkflow()} disabled={!bundle || importing}>
              {importing ? 'Importing...' : 'Import Workflow'}
            </button>
          </div>
        </>
      )}
    </div>
  )
}

function VersionBadge({ version, kind }: { version?: number; kind: 'staging' | 'prod' }) {
  if (!version) return <span className="adm-wf-badge adm-wf-badge--none">none</span>
  return <span className={`adm-wf-badge adm-wf-badge--${kind}`}>v{version}</span>
}

function LockBadge({ locked }: { locked: boolean }) {
  return locked
    ? <span className="adm-wf-badge adm-wf-badge--locked" title="Being edited in another session">&#128274; locked</span>
    : <span className="adm-wf-badge adm-wf-badge--none">unlocked</span>
}

function VersionHistoryModal({
  workflowId,
  onChanged,
  onClose,
}: {
  workflowId: number
  onChanged: () => void
  onClose: () => void
}) {
  const { toast } = useAdmin()
  const [workflow, setWorkflow] = useState<Workflow | null>(null)
  const [versions, setVersions] = useState<WorkflowVersion[] | null>(null)
  const [pending, setPending] = useState<number | null>(null)
  const [saving, setSaving] = useState(false)

  const fetchWorkflow = useCallback(async () => {
    const list = await adminApi<Workflow[]>('GET', '/api/v1/workflows')
    return list.find(w => w.id === workflowId) ?? null
  }, [workflowId])

  const load = useCallback(async () => {
    try {
      const [wf, vs] = await Promise.all([
        fetchWorkflow(),
        adminApi<WorkflowVersion[]>('GET', `/api/v1/workflows/${workflowId}/versions`),
      ])
      setWorkflow(wf)
      setVersions([...vs].sort((a, b) => b.version - a.version))
    } catch (e) {
      if (e instanceof AuthError) return
      toast(e instanceof Error ? e.message : 'Failed to load versions', 'error')
    }
  }, [workflowId, fetchWorkflow, toast])

  useEffect(() => {
    void load()
    const t = setInterval(() => void load(), REFRESH_INTERVAL_MS)
    return () => clearInterval(t)
  }, [load])

  const blocked = !workflow || workflow.locked || !!workflow.archived
  const blockedReason = workflow?.locked
    ? 'Workflow is locked by an editing session'
    : workflow?.archived
      ? 'Archived workflows cannot be promoted'
      : undefined

  const setProduction = async (version: number) => {
    setSaving(true)
    try {
      // Re-check the lock right before promoting; it may have been acquired since the last poll.
      const wf = await fetchWorkflow()
      setWorkflow(wf)
      if (!wf || wf.locked) {
        toast('Workflow is locked by an editing session', 'error')
        return
      }
      await adminApi('POST', `/api/v1/workflows/${workflowId}/versions/${version}/production`)
      toast(`Version ${version} set as production`, 'success')
      onChanged()
      await load()
    } catch (e) {
      if (e instanceof AuthError) return
      toast(e instanceof Error ? e.message : 'Failed to set production version', 'error')
    } finally {
      setSaving(false)
      setPending(null)
    }
  }

  return (
    <div>
      <h3 className="adm-modal-title">Version History: {workflow?.name ?? `#${workflowId}`}</h3>
      {workflow && (
        <p className="adm-modal-text">
          Staging <VersionBadge version={workflow.version} kind="staging" />{' '}
          Production <VersionBadge version={workflow.production_version} kind="prod" />{' '}
          <LockBadge locked={workflow.locked} />
        </p>
      )}
      {workflow?.locked && (
        <div className="adm-info-box">
          This workflow is currently locked by an editing session. Switching the production version is
          disabled until the lock is released.
        </div>
      )}
      {versions === null ? (
        <div className="adm-loader"><div className="diagram-card__spinner" /></div>
      ) : versions.length === 0 ? (
        <div className="adm-empty">No published versions yet.</div>
      ) : (
        <div className="adm-wf-versions">
          {versions.map(v => (
            <div key={v.version} className="adm-wf-version-row">
              <span className="adm-wf-version-num">v{v.version}</span>
              <span className="adm-wf-version-date">
                {v.published_at ? new Date(v.published_at).toLocaleString() : ''}
              </span>
              {v.production ? (
                <span className="adm-wf-badge adm-wf-badge--prod">production</span>
              ) : pending === v.version ? (
                <>
                  <span className="adm-wf-version-confirm">Set v{v.version} live for all consumers?</span>
                  <button className="adm-btn adm-btn--ghost adm-btn--sm" disabled={saving} onClick={() => setPending(null)}>
                    Cancel
                  </button>
                  <button
                    className="adm-btn adm-btn--danger adm-btn--sm"
                    disabled={saving || blocked}
                    onClick={() => void setProduction(v.version)}
                  >
                    {saving ? 'Switching...' : 'Confirm'}
                  </button>
                </>
              ) : (
                <button
                  className="adm-btn adm-btn--ghost adm-btn--sm"
                  disabled={blocked || pending !== null}
                  title={blockedReason}
                  onClick={() => setPending(v.version)}
                >
                  Set as Production
                </button>
              )}
              {v.publish_note && <div className="adm-wf-version-note">{v.publish_note}</div>}
            </div>
          ))}
        </div>
      )}
      <div className="adm-modal-actions">
        <button className="adm-btn adm-btn--ghost" onClick={onClose}>Close</button>
      </div>
    </div>
  )
}

export default function WorkflowsPanel() {
  const { toast, openModal, closeModal, confirm } = useAdmin()
  const [items, setItems] = useState<Workflow[]>([])
  const [search, setSearch] = useState('')
  const [showArchived, setShowArchived] = useState(false)

  const load = useCallback(async () => {
    try {
      const data = await adminApi<Workflow[]>('GET', '/api/v1/workflows')
      setItems(data)
    } catch (e) {
      if (e instanceof AuthError) return
      toast(e instanceof Error ? e.message : 'Failed to load workflows', 'error')
    }
  }, [toast])

  useEffect(() => {
    void load()
    const t = setInterval(() => void load(), REFRESH_INTERVAL_MS)
    return () => clearInterval(t)
  }, [load])

  const filtered = useMemo(() => {
    const q = search.toLowerCase()
    return items
      .filter(w => !!w.archived === showArchived)
      .filter(w => !q || w.name.toLowerCase().includes(q) || (w.description || '').toLowerCase().includes(q))
  }, [items, search, showArchived])

  const showHistory = (wf: Workflow) => {
    openModal(<VersionHistoryModal workflowId={wf.id} onChanged={() => void load()} onClose={closeModal} />)
  }

  const showImport = () => {
    openModal(<WorkflowImportModal onDone={() => void load()} onClose={closeModal} />)
  }

  const exportWorkflow = async (wf: Workflow) => {
    try {
      const headers: Record<string, string> = {}
      const key = getAdminKey()
      if (key) headers['X-API-Key'] = key
      const response = await fetch(`/api/v1/workflows/${wf.id}/export`, { headers })
      if (response.status === 401 || response.status === 403) throw new AuthError('auth')
      if (!response.ok) {
        const body = await response.json().catch(() => null) as { error?: string } | null
        throw new Error(body?.error || response.statusText)
      }

      const url = URL.createObjectURL(await response.blob())
      const link = document.createElement('a')
      link.href = url
      link.download = `${wf.name}.json`
      document.body.appendChild(link)
      link.click()
      link.remove()
      URL.revokeObjectURL(url)
      toast(`Workflow ${wf.name} exported`, 'success')
    } catch (e) {
      if (e instanceof AuthError) return
      toast(e instanceof Error ? e.message : 'Failed to export workflow', 'error')
    }
  }

  const downloadBackup = async () => {
    try {
      const headers: Record<string, string> = {}
      const key = getAdminKey()
      if (key) headers['X-API-Key'] = key
      const response = await fetch('/api/v1/workflows/export', { headers })
      if (response.status === 401 || response.status === 403) throw new AuthError('auth')
      if (!response.ok) {
        const body = await response.json().catch(() => null) as { error?: string } | null
        throw new Error(body?.error || response.statusText)
      }

      const url = URL.createObjectURL(await response.blob())
      const link = document.createElement('a')
      link.href = url
      link.download = 'workflows-backup.zip'
      document.body.appendChild(link)
      link.click()
      link.remove()
      URL.revokeObjectURL(url)
      toast('Workflow backup downloaded', 'success')
    } catch (e) {
      if (e instanceof AuthError) return
      toast(e instanceof Error ? e.message : 'Failed to download workflow backup', 'error')
    }
  }

  const archiveWorkflow = (wf: Workflow) => {
    confirm(`Archive workflow "${wf.name}"? It will stop serving production requests.`, async () => {
      try {
        await adminApi('POST', `/api/v1/workflows/${wf.id}/archive`)
        toast(`Workflow ${wf.name} archived`, 'success')
        void load()
      } catch (e) {
        if (e instanceof AuthError) return
        toast(e instanceof Error ? e.message : 'Failed to archive workflow', 'error')
      }
    })
  }

  const unarchiveWorkflow = (wf: Workflow) => {
    confirm(`Unarchive workflow "${wf.name}"? You must set a production version before it can serve requests.`, async () => {
      try {
        await adminApi('POST', `/api/v1/workflows/${wf.id}/unarchive`)
        toast(`Workflow ${wf.name} unarchived`, 'success')
        void load()
      } catch (e) {
        if (e instanceof AuthError) return
        toast(e instanceof Error ? e.message : 'Failed to unarchive workflow', 'error')
      }
    })
  }

  const deleteWorkflow = (wf: Workflow) => {
    confirm(`Permanently delete archived workflow "${wf.name}"? This cannot be undone.`, async () => {
      try {
        await adminApi('DELETE', `/api/v1/workflows/${wf.id}`)
        toast(`Workflow ${wf.name} deleted`, 'success')
        void load()
      } catch (e) {
        if (e instanceof AuthError) return
        toast(e instanceof Error ? e.message : 'Failed to delete workflow', 'error')
      }
    })
  }

  return (
    <div>
      <div className="adm-toolbar">
        <h2>Workflows</h2>
        <input
          className="adm-wf-search"
          type="text"
          placeholder="Search workflows..."
          value={search}
          onChange={e => setSearch(e.target.value)}
        />
        <label className="adm-wf-toggle">
          <input type="checkbox" checked={showArchived} onChange={e => setShowArchived(e.target.checked)} />
          Archived
        </label>
        <button className="adm-btn adm-btn--ghost" onClick={showImport}>Import JSON</button>
        <button className="adm-btn adm-btn--ghost" onClick={() => void downloadBackup()}>Download Backup</button>
        <button className="adm-btn adm-btn--ghost" onClick={() => void load()}>Refresh</button>
      </div>
      <div className="adm-info-box">
        Workflows are edited with the VS Code extension. Use the history to switch which published version
        serves production. Archive a workflow before permanently deleting it.
      </div>
      {filtered.length === 0 ? (
        <div className="adm-empty">
          {search ? 'No matching workflows.' : showArchived ? 'No archived workflows.' : 'No workflows found.'}
        </div>
      ) : (
        <table className="adm-table">
          <thead>
            <tr>
              <th>#</th>
              <th>Name</th>
              <th>Description</th>
              <th>Staging</th>
              <th>Production</th>
              <th>Lock</th>
              <th>Updated</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {filtered.map(wf => (
              <tr key={wf.id}>
                <td>{wf.id}</td>
                <td>{wf.name}</td>
                <td className="truncate" title={wf.description}>{wf.description || '—'}</td>
                <td>
                  <VersionBadge version={wf.version} kind="staging" />
                  {wf.has_draft && <span className="adm-wf-badge adm-wf-badge--draft">draft</span>}
                </td>
                <td><VersionBadge version={wf.production_version} kind="prod" /></td>
                <td><LockBadge locked={wf.locked} /></td>
                <td>{wf.updated_at || '—'}</td>
                <td className="adm-actions">
                  <button className="adm-icon-btn" title="Export workflow JSON" aria-label={`Export ${wf.name}`} onClick={() => void exportWorkflow(wf)}>&#8681;</button>
                  <button className="adm-icon-btn" title="Version history" onClick={() => showHistory(wf)}>&#128337;</button>
                  {wf.archived ? (
                    <>
                      <button className="adm-icon-btn" title="Unarchive workflow" aria-label={`Unarchive ${wf.name}`} onClick={() => unarchiveWorkflow(wf)}>&#8617;</button>
                      <button className="adm-icon-btn danger" title="Delete workflow" aria-label={`Delete ${wf.name}`} onClick={() => deleteWorkflow(wf)}>&#128465;</button>
                    </>
                  ) : (
                    <button className="adm-icon-btn" title="Archive workflow" aria-label={`Archive ${wf.name}`} onClick={() => archiveWorkflow(wf)}>&#128451;</button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}
