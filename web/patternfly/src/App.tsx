import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { BrowserRouter, Route, Routes } from 'react-router-dom'
import { AppSidebar } from './AppSidebar'
import { MultiSelectDropdown } from './MultiSelectDropdown'
import { TopBar, type TimeRange } from './TopBar'
import DiagramGrid from './charts/DiagramGrid'
import { ExternalDashboard } from './ExternalDashboard'
import { FederatedDashboard } from './FederatedDashboard'
import { JiraTableDashboard } from './JiraTableDashboard'
import { usesRepoFilter, usesTimeRange } from './charts/diagramRequest'
import { SYSTEM_FULLSEND_DASHBOARD_ID, dashboardDropdownDefaultValue, dashboardDropdowns, dashboardDropdownValue, isSystemFullsendDashboard } from './systemDashboards'
import {
  fetchAuthMe,
  fetchConfig,
  fetchDashboards,
  fetchOrgs,
  fetchProducts,
  fetchSidebarGroups,
  fetchTeamSources,
  fetchTeams,
  type AuthGrant,
  type Dashboard,
  type FrontendConfig,
  type Org,
  type Product,
  type Repo,
  type SidebarGroups,
  type Team,
  type WorkitemProject,
} from './api'

const SettingsPage = lazy(() => import('./settings/SettingsPage'))
const AdminPage = lazy(() => import('./admin/AdminPage'))
const StateOfTheUnion = lazy(() => import('./StateOfTheUnion'))
const MyContributions = lazy(() => import('./MyContributions'))
const QuickLinks = lazy(() => import('./QuickLinks'))

const INIT_PARAMS = new URLSearchParams(window.location.search)
const INITIAL_FEDERATION_READY = INIT_PARAMS.get('federation_ready') === '1'
const INITIAL_DASHBOARD = INIT_PARAMS.get('dashboard') || ''

function validDate(value: string | null): string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return ''
  const date = new Date(value + 'T00:00:00Z')
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : ''
}

const INIT_FROM = validDate(INIT_PARAMS.get('from'))
const INIT_TO = validDate(INIT_PARAMS.get('to'))
const INIT_RANGE = INIT_PARAMS.get('range')
const INITIAL_TIME_RANGE: TimeRange = INIT_RANGE === 'days60' || INIT_RANGE === 'days90'
  ? INIT_RANGE
  : INIT_RANGE === 'custom' && INIT_FROM && INIT_TO && INIT_FROM <= INIT_TO ? 'custom' : 'days30'

function scopeInLists(orgs: Org[], products: Product[], teams: Team[], org: string, product: string, team: string): boolean {
  if (!org && !product && !team) return false
  if (org && !orgs.some(item => item.id === org)) return false
  if (product && !products.some(item => item.id === product)) return false
  if (team && !teams.some(item => item.id === team)) return false
  return true
}

function landingScope(orgs: Org[], products: Product[], grant: AuthGrant): { org: string; product: string; team: string } | null {
  const org = grant.orgs?.find(item => item.aggregate)
  if (org) return { org: org.id, product: '', team: '' }
  const product = grant.products?.find(item => item.aggregate)
  if (product) {
    const parent = orgs.find(item => item.products?.includes(product.id))
    return { org: parent?.id || '', product: product.id, team: '' }
  }
  const team = grant.teams?.[0]
  if (!team) return null
  const parentProduct = products.find(item => item.teams?.includes(team))
  const parentOrg = parentProduct ? orgs.find(item => item.products?.includes(parentProduct.id)) : undefined
  return { org: parentOrg?.id || '', product: parentProduct?.id || '', team }
}

function dashboardScopes(
  orgs: Org[],
  products: Product[],
  selectedOrg: string,
  selectedProduct: string,
  selectedTeam: string,
): Array<{ ownerType: 'org' | 'product' | 'team'; ownerId: string }> {
  const productID = selectedTeam
    ? products.find(product => product.teams?.includes(selectedTeam))?.id || selectedProduct
    : selectedProduct
  const orgID = productID
    ? orgs.find(org => org.products?.includes(productID))?.id || selectedOrg
    : selectedOrg
  const scopes: Array<{ ownerType: 'org' | 'product' | 'team'; ownerId: string }> = []
  if (selectedTeam) scopes.push({ ownerType: 'team', ownerId: selectedTeam })
  if (productID) scopes.push({ ownerType: 'product', ownerId: productID })
  if (orgID) scopes.push({ ownerType: 'org', ownerId: orgID })
  return scopes
}

export function App() {
  const [config, setConfig] = useState<FrontendConfig | null>(null)
  const [orgs, setOrgs] = useState<Org[]>([])
  const [allProducts, setAllProducts] = useState<Product[]>([])
  const [allTeams, setAllTeams] = useState<Team[]>([])
  const [dashboards, setDashboards] = useState<Dashboard[]>([])
  const [systemDashboards, setSystemDashboards] = useState<Dashboard[]>([])
  const [sidebarGroups, setSidebarGroups] = useState<SidebarGroups>({})
  const [activeDashboard, setActiveDashboard] = useState('')
  const [stationSelection, setStationSelection] = useState('all')
  const pendingDashboard = useRef(INITIAL_DASHBOARD)
  const federationBootstrapStarted = useRef(false)
  const [federationBootstrapping, setFederationBootstrapping] = useState(false)
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [selectedOrg, setSelectedOrg] = useState(INIT_PARAMS.get('org') || '')
  const [selectedProduct, setSelectedProduct] = useState(INIT_PARAMS.get('product') || '')
  const [selectedTeam, setSelectedTeam] = useState(INIT_PARAMS.get('team') || '')
  const [timeRange, setTimeRange] = useState<TimeRange>(INITIAL_TIME_RANGE)
  const [customFrom, setCustomFrom] = useState(INIT_FROM)
  const [customTo, setCustomTo] = useState(INIT_TO)
  const [repos, setRepos] = useState<Repo[]>([])
  const sourceKey = `${selectedTeam}|${selectedProduct}`
  const [loadedSourceKey, setLoadedSourceKey] = useState<string | null>(null)
  const [sourceLoadError, setSourceLoadError] = useState(false)
  const [projects, setProjects] = useState<WorkitemProject[]>([])
  const [selectedRepos, setSelectedRepos] = useState<string[]>(() => [...new Set(INIT_PARAMS.getAll('repo').filter(Boolean))])
  const [selectedProjects, setSelectedProjects] = useState<string[]>([])
  const [fullsendScope, setFullsendScope] = useState<Record<string, string>>({
    systems: INIT_PARAMS.get('systems') || 'all',
    org: INIT_PARAMS.get('fullsend_org') || 'all',
  })
  const [aggregateDashboardScope, setAggregateDashboardScope] = useState<Record<string, string>>({})
  const [scopeReady, setScopeReady] = useState(false)
  const [noAccess, setNoAccess] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settingsClosing, setSettingsClosing] = useState(false)
  const [adminOpen, setAdminOpen] = useState(false)
  const [adminClosing, setAdminClosing] = useState(false)
  const [federationReady] = useState(INITIAL_FEDERATION_READY)

  const closeSettings = () => {
    setSettingsClosing(true)
    setTimeout(() => { setSettingsOpen(false); setSettingsClosing(false) }, 250)
  }

  const closeAdmin = () => {
    setAdminClosing(true)
    setTimeout(() => { setAdminOpen(false); setAdminClosing(false) }, 250)
  }

  const openAdmin = () => {
    setSettingsOpen(false)
    setSettingsClosing(false)
    setAdminOpen(true)
  }

  useEffect(() => {
    let cancelled = false
    fetchConfig().then(setConfig).catch(() => setConfig(null))
    Promise.all([fetchOrgs(), fetchProducts(), fetchTeams(), fetchAuthMe().catch(() => null), fetchDashboards('system', 'system'), fetchSidebarGroups().catch(() => ({}))])
      .then(([o, p, t, me, systems, groups]) => {
        if (cancelled) return
        const loadedOrgs = o || []
        const loadedProducts = p || []
        const loadedTeams = t || []
        setOrgs(loadedOrgs)
        setAllProducts(loadedProducts)
        setAllTeams(loadedTeams)
        setSystemDashboards(systems || [])
        setSidebarGroups(groups)
        const urlOrg = INIT_PARAMS.get('org') || ''
        const urlProduct = INIT_PARAMS.get('product') || ''
        const urlTeam = INIT_PARAMS.get('team') || ''
        const urlEmpty = !urlOrg && !urlProduct && !urlTeam
        const grant = me?.grant
        if (!me || !grant) {
          setNoAccess(false)
        } else if (me.is_admin && urlEmpty) {
          setNoAccess(false)
        } else if (scopeInLists(loadedOrgs, loadedProducts, loadedTeams, urlOrg, urlProduct, urlTeam)) {
          setNoAccess(false)
        } else if (me.is_admin) {
          setSelectedOrg('')
          setSelectedProduct('')
          setSelectedTeam('')
          setNoAccess(false)
        } else {
          const next = landingScope(loadedOrgs, loadedProducts, grant)
          if (!next) {
            setSelectedOrg('')
            setSelectedProduct('')
            setSelectedTeam('')
            setNoAccess(true)
          } else {
            setSelectedOrg(next.org)
            setSelectedProduct(next.product)
            setSelectedTeam(next.team)
            setNoAccess(false)
          }
        }
        setScopeReady(true)
      })
      .catch(() => { if (!cancelled) setScopeReady(true) })
    return () => { cancelled = true }
  }, [])

  useEffect(() => {
    let cancelled = false
    const scopes = dashboardScopes(orgs, allProducts, selectedOrg, selectedProduct, selectedTeam)
    const isSystemDashboard = (dashboardID: string) => systemDashboards.some(dashboard => dashboard.dashboard_id === dashboardID)
    if (scopes.length === 0) {
      setDashboards([])
      if (pendingDashboard.current && isSystemDashboard(pendingDashboard.current)) {
        setActiveDashboard(pendingDashboard.current)
        pendingDashboard.current = ''
      }
      else if (isSystemDashboard(activeDashboard)) setActiveDashboard(activeDashboard)
      else if (pendingDashboard.current === SYSTEM_FULLSEND_DASHBOARD_ID || activeDashboard === SYSTEM_FULLSEND_DASHBOARD_ID) setActiveDashboard(SYSTEM_FULLSEND_DASHBOARD_ID)
      else setActiveDashboard('')
      return
    }

    Promise.allSettled(scopes.map(scope => fetchDashboards(scope.ownerType, scope.ownerId)))
      .then(results => {
        if (cancelled) return
        const list = results.flatMap(result => result.status === 'fulfilled' ? result.value : [])
        setDashboards(list)
        const pending = pendingDashboard.current
        if (pending && (list.some(d => d.dashboard_id === pending) || isSystemDashboard(pending))) {
          setActiveDashboard(pending)
        } else if (!isSystemDashboard(activeDashboard)) {
          setActiveDashboard(list.length > 0 ? list[0]!.dashboard_id : '')
        }
        pendingDashboard.current = ''
      })
      .catch(() => {
        if (cancelled) return
        setDashboards([])
        if (activeDashboard !== SYSTEM_FULLSEND_DASHBOARD_ID) setActiveDashboard('')
        pendingDashboard.current = ''
      })
    return () => { cancelled = true }
  }, [orgs, allProducts, selectedOrg, selectedProduct, selectedTeam, systemDashboards])

  useEffect(() => {
    let cancelled = false
    setSelectedProjects([])
    setLoadedSourceKey(null)
    setSourceLoadError(false)

    const teamIds = selectedTeam
      ? [selectedTeam]
      : (allProducts.find(p => p.id === selectedProduct)?.teams || [])

    Promise.all(teamIds.map(tid => fetchTeamSources(tid)))
      .then(results => {
        if (cancelled) return
        const mergedRepos = new Map<string, Repo>()
        const mergedProjects = new Map<string, WorkitemProject>()
        for (const { repos: r, projects: p } of results) {
          for (const repo of r) mergedRepos.set(`${repo.owner}/${repo.name}`, repo)
          for (const project of p) {
            if (project.type === 'jira') mergedProjects.set(project.id, project)
          }
        }
        setRepos([...mergedRepos.values()])
        setProjects([...mergedProjects.values()])
        setLoadedSourceKey(sourceKey)
      })
      .catch(() => {
        if (cancelled) return
        setSourceLoadError(true)
        setRepos([])
        setProjects([])
        setLoadedSourceKey(sourceKey)
      })

    return () => { cancelled = true }
  }, [selectedTeam, selectedProduct, allProducts, sourceKey])

  useEffect(() => {
    const params = new URLSearchParams()
    if (selectedOrg) params.set('org', selectedOrg)
    if (selectedProduct) params.set('product', selectedProduct)
    if (selectedTeam) params.set('team', selectedTeam)
    if (activeDashboard) params.set('dashboard', activeDashboard)
    if (activeDashboard === SYSTEM_FULLSEND_DASHBOARD_ID) {
      params.set('systems', fullsendScope.systems || 'all')
      params.set('fullsend_org', fullsendScope.org || 'all')
    }
    for (const repo of selectedRepos) params.append('repo', repo)
    params.set('range', timeRange)
    if (timeRange === 'custom') {
      if (customFrom) params.set('from', customFrom)
      if (customTo) params.set('to', customTo)
    }
    const search = params.toString()
    const url = search ? `${window.location.pathname}?${search}` : window.location.pathname
    window.history.replaceState(null, '', url)
  }, [selectedOrg, selectedProduct, selectedTeam, activeDashboard, selectedRepos, timeRange, customFrom, customTo, fullsendScope])

  const productMap = useMemo(() => {
    const map = new Map<string, Product>()
    for (const p of allProducts) map.set(p.id, p)
    return map
  }, [allProducts])

  const teamMap = useMemo(() => {
    const map = new Map<string, Team>()
    for (const t of allTeams) map.set(t.id, t)
    return map
  }, [allTeams])

  const orgOptions = useMemo(
    () => orgs.map(o => ({ value: o.id, label: o.name })),
    [orgs],
  )

  const productOptions = useMemo(() => {
    if (!selectedOrg) return []
    const org = orgs.find(o => o.id === selectedOrg)
    if (!org?.products) return []
    return org.products
      .map(pid => productMap.get(pid))
      .filter((p): p is Product => !!p)
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(p => ({ value: p.id, label: p.name }))
  }, [selectedOrg, orgs, productMap])

  const teamOptions = useMemo(() => {
    if (!selectedProduct) return []
    const product = productMap.get(selectedProduct)
    if (!product?.teams) return []
    return product.teams
      .map(tid => teamMap.get(tid))
      .filter((t): t is Team => !!t)
      .sort((a, b) => (a.name || a.id).localeCompare(b.name || b.id))
      .map(t => ({ value: t.id, label: t.name || t.id }))
  }, [selectedProduct, productMap, teamMap])

  const navigationDashboards = useMemo(
    () => [...systemDashboards, ...dashboards],
    [systemDashboards, dashboards],
  )

  const federationAvailable = useMemo(() => navigationDashboards.some(dashboard => {
    if (dashboard.type !== 'federated' || !dashboard.config || typeof dashboard.config !== 'object' || Array.isArray(dashboard.config)) return false
    const config = dashboard.config as { target_id?: unknown; upstream_url?: unknown; audience?: unknown }
    return (typeof config.target_id === 'string' && config.target_id.trim() !== '')
      || (typeof config.upstream_url === 'string' && config.upstream_url.trim() !== ''
        && typeof config.audience === 'string' && config.audience.trim() !== '')
  }), [navigationDashboards])

  const startFederationBootstrap = useCallback((dashboardID?: string, automatic = false) => {
    if (federationBootstrapStarted.current || !config?.federation_gateway_url) return
    const attemptKey = `orgpulse:federation-bootstrap:${config.federation_gateway_url}`
    if (automatic) {
      try {
        if (window.sessionStorage.getItem(attemptKey) === '1') return
        window.sessionStorage.setItem(attemptKey, '1')
      } catch {
        // The in-memory guard still prevents duplicate redirects when storage is unavailable.
      }
      setFederationBootstrapping(true)
    }
    federationBootstrapStarted.current = true
    const returnURL = new URL(window.location.href)
    const selectedDashboard = dashboardID || activeDashboard || pendingDashboard.current || INITIAL_DASHBOARD
    if (selectedDashboard) returnURL.searchParams.set('dashboard', selectedDashboard)
    returnURL.searchParams.delete('federation_ready')
    const returnPath = `${returnURL.pathname}${returnURL.search}`
    window.setTimeout(() => {
      window.location.assign(`${config.federation_gateway_url}/f/bootstrap?return=${encodeURIComponent(returnPath)}`)
    }, automatic ? 50 : 0)
  }, [activeDashboard, config?.federation_gateway_url])

  useEffect(() => {
    if (federationReady || federationBootstrapStarted.current || !scopeReady || !federationAvailable || !config?.federation_gateway_url) return
    startFederationBootstrap(undefined, true)
  }, [config?.federation_gateway_url, federationAvailable, federationReady, scopeReady, startFederationBootstrap])

  useEffect(() => {
    const resetFederationBootstrap = (event: PageTransitionEvent) => {
      if (!event.persisted) return
      federationBootstrapStarted.current = false
      setFederationBootstrapping(false)
    }
    window.addEventListener('pageshow', resetFederationBootstrap)
    return () => window.removeEventListener('pageshow', resetFederationBootstrap)
  }, [])

  const currentDashboard = useMemo(
    () => navigationDashboards.find(d => d.dashboard_id === activeDashboard),
    [navigationDashboards, activeDashboard],
  )

  const isIssueDashboard = currentDashboard?.type === 'issuecycletime'
  const isProductDashboard = currentDashboard?.type === 'product-dashboard'
  const isStationUsage = currentDashboard?.type === 'station-usage'
  const isExternalDashboard = currentDashboard?.type === 'external'
  const isFederatedDashboard = currentDashboard?.type === 'federated'
  const isJiraTableDashboard = currentDashboard?.type === 'jira-table'
  const isSystemJiraTableDashboard = isJiraTableDashboard && currentDashboard?.owner_type === 'system'
  const isOrgDashboard = currentDashboard?.type === 'org-dashboard'
  const isAggregateDashboard = isProductDashboard || isOrgDashboard
  const usesRepos = !isStationUsage && !isIssueDashboard && usesRepoFilter(currentDashboard?.type)
  const needsSourceData = usesRepos || isIssueDashboard
  const isSystemFullsend = isSystemFullsendDashboard(currentDashboard)
  const configuredDropdowns = useMemo(
    () => dashboardDropdowns(currentDashboard?.config),
    [currentDashboard?.config],
  )
  const aggregateDashboardDropdownScope = useMemo(
    () => Object.fromEntries(configuredDropdowns.map(dropdown => [
      dropdown.reference,
      dashboardDropdownValue(dropdown, aggregateDashboardScope[dropdown.reference]),
    ])),
    [configuredDropdowns, aggregateDashboardScope],
  )

  const selectFullsendDropdown = (reference: string, value: string) => {
    setFullsendScope(scope => {
      const next = { ...scope, [reference]: value }
      if (value !== 'all') {
        for (const dropdown of configuredDropdowns) {
          if (dropdown.reference !== reference) next[dropdown.reference] = 'all'
        }
      }
      return next
    })
  }

  const selectAggregateDashboardDropdown = (reference: string, value: string) => {
    setAggregateDashboardScope(scope => ({ ...scope, [reference]: value }))
  }

  const repoItems = useMemo(
    () => repos.map(r => ({
      value: `${r.owner}/${r.name}`,
      label: `${r.owner}/${r.name}`,
      group: r.type,
    })),
    [repos],
  )

  const projectItems = useMemo(
    () => projects.map(p => ({
      value: p.id,
      label: p.projectname || p.jiraproject || p.id,
      group: p.type,
    })),
    [projects],
  )

  const unavailableRepos = selectedRepos.filter(value => !repoItems.some(item => item.value === value))

  const topBarTitle = currentDashboard?.title || 'State of the Union'
  const topBarSubtitle = currentDashboard?.description || 'Your personalized overview across the platform'

  if (adminOpen && config) {
    return (
      <BrowserRouter>
        <Suspense fallback={<div className="settings-loader"><div className="diagram-card__spinner" /></div>}>
          <AdminPage isAdmin={config.is_admin} closing={adminClosing} onBack={closeAdmin} />
        </Suspense>
      </BrowserRouter>
    )
  }

  return (
    <BrowserRouter>
      <AppSidebar
        isOpen={sidebarOpen}
        onToggle={() => setSidebarOpen(prev => !prev)}
        username={config?.user_name || ''}
        isAdmin={config?.is_admin}
        testMode={config?.test_mode}
        dashboards={navigationDashboards}
        sidebarGroups={sidebarGroups}
        activeDashboard={activeDashboard}
        onDashboardSelect={id => { setActiveDashboard(id); if (settingsOpen) closeSettings() }}
        onSettingsClick={() => settingsOpen ? closeSettings() : setSettingsOpen(true)}
        onLogout={() => { window.location.href = '/oauth2/sign_out' }}
      />
      <main className={`app-main ${sidebarOpen ? 'app-main--expanded' : 'app-main--collapsed'}`}>
        {settingsOpen && config ? (
          <Suspense fallback={<div className="settings-loader"><div className="diagram-card__spinner" /></div>}>
            <SettingsPage config={config} closing={settingsClosing} onBack={closeSettings} onAdmin={openAdmin} />
          </Suspense>
        ) : (
        <>
        <TopBar
          title={topBarTitle}
          subtitle={topBarSubtitle}
          orgs={orgOptions}
          products={productOptions}
          teams={teamOptions}
          selectedOrg={selectedOrg}
          selectedProduct={selectedProduct}
          selectedTeam={selectedTeam}
          onOrgChange={v => { setSelectedOrg(v); setSelectedProduct(''); setSelectedTeam(''); setSelectedRepos([]); setSelectedProjects([]) }}
          onProductChange={v => { setSelectedProduct(v); setSelectedTeam(''); setSelectedRepos([]); setSelectedProjects([]) }}
          onTeamChange={v => { setSelectedTeam(v); setSelectedRepos([]); setSelectedProjects([]) }}
          timeRange={timeRange}
          customFrom={customFrom}
          customTo={customTo}
          onTimeRangeChange={setTimeRange}
          onCustomRangeApply={(from, to) => { setCustomFrom(from); setCustomTo(to) }}
          timeRangeEnabled={!!currentDashboard && usesTimeRange(currentDashboard.type)}
          timeRangeVisible={!isAggregateDashboard && !isExternalDashboard && !isFederatedDashboard && !isJiraTableDashboard}
          scopeEnabled={!isSystemFullsend}
        />
        {federationBootstrapping ? (
          <div className="dashboard-content">
            <div className="dashboard-empty" role="status">Preparing your federated dashboard session…</div>
          </div>
        ) : !scopeReady ? (
          <div className="settings-loader"><div className="diagram-card__spinner" /></div>
        ) : noAccess && !isSystemFullsend && !isSystemJiraTableDashboard && !isFederatedDashboard ? (
          <div className="dashboard-content">
            <div className="dashboard-empty">You do not have access to an organization, product, or team.</div>
          </div>
        ) : (
        <Routes>
          <Route path="/" element={
            !currentDashboard ? (
              <div className="dashboard-content dashboard-content--fit">
                <div className="home-columns">
                  <div className="home-col-main">
                    <Suspense fallback={<div className="settings-loader"><div className="diagram-card__spinner" /></div>}>
                      <StateOfTheUnion />
                    </Suspense>
                  </div>
                  <div className="home-col-side">
                    <Suspense fallback={<div className="settings-loader"><div className="diagram-card__spinner" /></div>}>
                      <QuickLinks />
                    </Suspense>
                    <Suspense fallback={<div className="settings-loader"><div className="diagram-card__spinner" /></div>}>
                      <MyContributions />
                    </Suspense>
                  </div>
                </div>
              </div>
            ) : (
              <div className={`dashboard-content${isExternalDashboard || isFederatedDashboard ? ' dashboard-content--external' : ''}`}>
                {isExternalDashboard ? (
                  <ExternalDashboard dashboard={currentDashboard} />
                ) : isFederatedDashboard ? (
                  <FederatedDashboard dashboard={currentDashboard} gatewayURL={config?.federation_gateway_url} ready={federationReady} onBootstrap={startFederationBootstrap} />
                ) : isJiraTableDashboard ? (
                  <JiraTableDashboard dashboard={currentDashboard} />
                ) : isSystemFullsend ? (
                  <div className="content-filter-bar">
                    {configuredDropdowns.map(dropdown => {
                      const defaultValue = dashboardDropdownDefaultValue(dropdown)
                      return <div key={dropdown.reference} className="content-filter-bar__group">
                        <label className="content-filter-bar__label" htmlFor={`fullsend-${dropdown.reference}-select`}>{dropdown.label}</label>
                        <select id={`fullsend-${dropdown.reference}-select`} className="content-filter-bar__select" value={fullsendScope[dropdown.reference] || defaultValue} onChange={e => selectFullsendDropdown(dropdown.reference, e.target.value)}>
                          {dropdown.options.map(option => <option key={option.key} value={option.key}>{option.value}</option>)}
                        </select>
                      </div>
                    })}
                  </div>
                ) : isAggregateDashboard && configuredDropdowns.length > 0 ? (
                  <div className="content-filter-bar">
                    {configuredDropdowns.map(dropdown => (
                      <div key={dropdown.reference} className="content-filter-bar__group">
                        <label className="content-filter-bar__label" htmlFor={`dashboard-${dropdown.reference}-select`}>{dropdown.label}</label>
                        <select id={`dashboard-${dropdown.reference}-select`} className="content-filter-bar__select" value={aggregateDashboardDropdownScope[dropdown.reference]} onChange={e => selectAggregateDashboardDropdown(dropdown.reference, e.target.value)}>
                          {dropdown.options.map(option => <option key={option.key} value={option.key}>{option.value}</option>)}
                        </select>
                      </div>
                    ))}
                  </div>
                ) : isStationUsage ? (
                  <div className="content-filter-bar">
                    <label className="content-filter-bar__label" htmlFor="station-usage-filter">Station</label>
                    <select id="station-usage-filter" className="content-filter-bar__select" value={stationSelection} onChange={event => setStationSelection(event.target.value)}>
                      <option value="all">All stations</option>
                      <option value="rfe">RFE Autofixer</option>
                      <option value="epic">Epic Decomposer</option>
                      <option value="strategy">Strategy Creator</option>
                    </select>
                  </div>
                ) : (usesRepos && repoItems.length > 0) ? (
                  <div className="content-filter-bar">
                    <span className="content-filter-bar__label">Repository</span>
                    <MultiSelectDropdown
                      id="repo-select"
                      label={
                        selectedRepos.length === 0 || selectedRepos.length === repoItems.length
                          ? `All Repositories (${repoItems.length})`
                          : `${selectedRepos.length} selected`
                      }
                      items={repoItems}
                      selected={selectedRepos.length > 0 ? selectedRepos : repoItems.map(r => r.value)}
                      onChange={sel => setSelectedRepos(sel.length === repoItems.length ? [] : sel)}
                      grouped
                    />
                  </div>
                ) : (isIssueDashboard && projectItems.length > 0) ? (
                  <div className="content-filter-bar">
                    <span className="content-filter-bar__label">Project</span>
                    <MultiSelectDropdown
                      id="project-select"
                      label={
                        selectedProjects.length === 0 || selectedProjects.length === projectItems.length
                          ? `All Projects (${projectItems.length})`
                          : `${selectedProjects.length} selected`
                      }
                      items={projectItems}
                      selected={selectedProjects.length > 0 ? selectedProjects : projectItems.map(p => p.value)}
                      onChange={sel => setSelectedProjects(sel.length === projectItems.length ? [] : sel)}
                      grouped
                    />
                  </div>
                ) : null}
                {!isJiraTableDashboard && !isExternalDashboard && !isFederatedDashboard && (isSystemFullsend || !needsSourceData || loadedSourceKey === sourceKey) && (isSystemFullsend ? <DiagramGrid
                  key={SYSTEM_FULLSEND_DASHBOARD_ID}
                  dashboard={currentDashboard}
                  repos={[]}
                  selectedRepos={[]}
                  projects={[]}
                  selectedProjects={[]}
                  timeRange={timeRange}
                  customFrom={customFrom}
                  customTo={customTo}
                  scope={fullsendScope}
                /> : sourceLoadError && needsSourceData ? (
                  <div className="dashboard-empty">Unable to load team sources. Please reload and try again.</div>
                ) : usesRepos && unavailableRepos.length > 0 ? (
                  <div className="dashboard-empty">The linked repository selection is unavailable for this team or product: {unavailableRepos.join(', ')}. Choose an available repository to view metrics.</div>
                ) : isIssueDashboard && projects.length === 0 ? (
                  <div className="dashboard-empty">No Jira source is configured for this selection. Add a Jira source to view issue metrics.</div>
                ) : <DiagramGrid
                  key={`${sourceKey}|${activeDashboard}|${isStationUsage ? stationSelection : ''}`}
                  dashboard={currentDashboard}
                  repos={repos}
                  selectedRepos={selectedRepos}
                  projects={projects}
                  selectedProjects={selectedProjects}
                  timeRange={timeRange}
                  customFrom={customFrom}
                  customTo={customTo}
                  scope={isStationUsage
                    ? { station: stationSelection }
                    : isProductDashboard
                    ? { ...aggregateDashboardDropdownScope, productid: currentDashboard.owner_id }
                    : isOrgDashboard
                      ? { ...aggregateDashboardDropdownScope, orgid: currentDashboard.owner_id }
                      : undefined}
                />)}
              </div>
            )
          } />
        </Routes>
        )}
        </>
        )}
      </main>
    </BrowserRouter>
  )
}
