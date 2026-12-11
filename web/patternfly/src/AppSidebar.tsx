import { Fragment, useRef, useState } from 'react'
import {
  Nav,
  NavItem,
  NavList,
  Tooltip,
} from '@patternfly/react-core'
import {
  HomeIcon,
  ChartLineIcon,
  ChartBarIcon,
  AngleDoubleLeftIcon,
  AngleDoubleRightIcon,
  AngleDownIcon,
  AngleRightIcon,
  UserIcon,
  CogIcon,
  SignOutAltIcon,
  CodeBranchIcon,
  CheckCircleIcon,
  TaskIcon,
  ShieldAltIcon,
  BrainIcon,
  TachometerAltIcon,
  TableIcon,
} from '@patternfly/react-icons'
import type { ComponentType } from 'react'
import type { Dashboard, SidebarGroups } from './api'

const iconMap: Record<string, ComponentType> = {
  ChartLineIcon,
  ChartBarIcon,
  CodeBranchIcon,
  CheckCircleIcon,
  TaskIcon,
  ShieldAltIcon,
  BrainIcon,
  TachometerAltIcon,
  TableIcon,
}

function DashboardIcon({ name }: { name?: string }) {
  const Icon = (name && iconMap[name]) || ChartLineIcon
  return <Icon />
}

interface AppSidebarProps {
  isOpen: boolean
  onToggle: () => void
  username?: string
  isAdmin?: boolean
  testMode?: boolean
  dashboards: Dashboard[]
  sidebarGroups: SidebarGroups
  activeDashboard: string
  onDashboardSelect: (id: string) => void
  onSettingsClick: () => void
  onLogout?: () => void
}

export function AppSidebar({
  isOpen,
  onToggle,
  username,
  dashboards,
  sidebarGroups,
  activeDashboard,
  isAdmin,
  testMode,
  onLogout,
  onDashboardSelect,
  onSettingsClick,
}: AppSidebarProps) {
  const isHome = !activeDashboard
  const isStationCosts = (dashboard: Dashboard) => dashboard.owner_type === 'team'
    && dashboard.type === 'station-usage'
  const isFederated = (dashboard: Dashboard) => dashboard.type === 'federated'
  const dashboardGroupID = (dashboard: Dashboard) => {
    if (!dashboard.config || typeof dashboard.config !== 'object' || Array.isArray(dashboard.config)) return ''
    const groupID = (dashboard.config as { groupID?: unknown }).groupID
    return typeof groupID === 'string' ? groupID.trim() : ''
  }
  const teamDashboards = dashboards.filter(dashboard => dashboard.owner_type === 'team' && !isStationCosts(dashboard) && !isFederated(dashboard))
  const stationCosts = dashboards.filter(isStationCosts)
  const federatedDashboards = dashboards.filter(isFederated)
  const aisdlcIndex = teamDashboards.findIndex(dashboard => dashboard.dashboard_id === 'aisdlc')
  const teamNavigation = [...teamDashboards]
  teamNavigation.splice(aisdlcIndex >= 0 ? aisdlcIndex + 1 : teamNavigation.length, 0, ...stationCosts)
  const dashboardSections = [
    { label: 'Infrastructure', dashboards: dashboards.filter(dashboard => dashboard.owner_type === 'system' && !isFederated(dashboard)) },
    { label: 'External Dashboards', dashboards: federatedDashboards },
    { label: 'Organization', dashboards: dashboards.filter(dashboard => dashboard.owner_type === 'org' && !isFederated(dashboard)) },
    { label: 'Product', dashboards: dashboards.filter(dashboard => dashboard.owner_type === 'product' && !isFederated(dashboard)) },
    { label: 'Team Metrics', dashboards: teamNavigation },
  ]
  const visibleDashboards = dashboardSections.flatMap(section => section.dashboards)
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set())
  const [expandedFederatedGroups, setExpandedFederatedGroups] = useState<Set<string>>(() => new Set())
  const toggleGroup = (key: string) => {
    setCollapsedGroups(current => {
      const next = new Set(current)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }
  const toggleFederatedGroup = (key: string) => {
    setExpandedFederatedGroups(current => {
      const next = new Set(current)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }
  const hasToggled = useRef(false)
  const animate = hasToggled.current
  if (!hasToggled.current) hasToggled.current = true

  if (!isOpen) {
    return (
      <div className={`sidebar-rail${animate ? ' sidebar-rail--animated' : ''}`}>
        <div className="sidebar-rail__header">
          <Tooltip content="Expand sidebar" position="right">
            <button
              className="sidebar-rail__item"
              onClick={onToggle}
              aria-label="Expand sidebar"
            >
              <AngleDoubleRightIcon />
            </button>
          </Tooltip>
        </div>
        <nav className="sidebar-rail__nav">
          <Tooltip content="Home" position="right">
            <button
              className={`sidebar-rail__item${isHome ? ' sidebar-rail__item--active' : ''}`}
              onClick={() => { onDashboardSelect(''); onToggle() }}
              aria-label="Home"
            >
              <HomeIcon />
            </button>
          </Tooltip>
          {visibleDashboards.map(db => (
            <Tooltip key={db.auto_id} content={db.title} position="right">
              <button
                className={`sidebar-rail__item${activeDashboard === db.dashboard_id ? ' sidebar-rail__item--active' : ''}`}
                onClick={() => { onDashboardSelect(db.dashboard_id); onToggle() }}
                aria-label={db.title}
              >
                <DashboardIcon name={db.icon} />
              </button>
            </Tooltip>
          ))}
        </nav>
        <div className="sidebar-rail__footer">
          {testMode && (
            <Tooltip content="Test Mode" position="right">
              <span className="sidebar-rail__badge sidebar-rail__badge--test">T</span>
            </Tooltip>
          )}
          {isAdmin && (
            <Tooltip content="Admin" position="right">
              <span className="sidebar-rail__badge sidebar-rail__badge--admin">A</span>
            </Tooltip>
          )}
          <Tooltip content={username || 'User'} position="right">
            <button className="sidebar-rail__item" aria-label="User">
              <UserIcon />
            </button>
          </Tooltip>
          {onLogout && (
            <Tooltip content="Log out" position="right">
              <button className="sidebar-rail__item" aria-label="Log out" onClick={onLogout}>
                <SignOutAltIcon />
              </button>
            </Tooltip>
          )}
          <Tooltip content="Settings" position="right">
            <button className="sidebar-rail__item" aria-label="Settings" onClick={onSettingsClick}>
              <CogIcon />
            </button>
          </Tooltip>
        </div>
      </div>
    )
  }

  return (
    <div className={`app-sidebar${animate ? ' app-sidebar--animated' : ''}`}>
      <div className="sidebar-header">
        <img src="https://www.redhat.com/favicon.ico" alt="" className="sidebar-header__logo" />
        <div className="sidebar-header__text">
          <div className="sidebar-header__title">Pulse</div>
          <div className="sidebar-header__subtitle">Engineering Metrics</div>
        </div>
        <button className="sidebar-header__collapse" onClick={onToggle} aria-label="Collapse sidebar">
          <AngleDoubleLeftIcon />
        </button>
      </div>
      <div className="sidebar-body">
        <Nav>
          <NavList>
            <NavItem
              itemId="home"
              isActive={isHome}
              onClick={() => onDashboardSelect('')}
              icon={<HomeIcon />}
            >
              Home
            </NavItem>
            {dashboardSections.map(section => {
              if (section.dashboards.length === 0) return null
              const groups = new Map<string, Dashboard[]>()
              const topLevel: Dashboard[] = []
              for (const dashboard of section.dashboards) {
                const groupID = dashboardGroupID(dashboard)
                if (!groupID || !sidebarGroups[groupID]) {
                  topLevel.push(dashboard)
                  continue
                }
                groups.set(groupID, [...(groups.get(groupID) || []), dashboard])
              }
              return (
                <Fragment key={section.label}>
                  <li className="sidebar-nav-section">{section.label}</li>
                    {topLevel.map(db => (
                    <NavItem
                      key={db.auto_id}
                      itemId={db.dashboard_id}
                      isActive={activeDashboard === db.dashboard_id}
                      onClick={() => onDashboardSelect(db.dashboard_id)}
                      icon={<DashboardIcon name={db.icon} />}
                    >
                      {db.title}
                    </NavItem>
                  ))}
                    {[...groups.entries()].map(([groupID, groupDashboards]) => {
                      const groupKey = `${section.label}:${groupID}`
                      const federatedSection = section.label === 'External Dashboards'
                      const collapsed = federatedSection ? !expandedFederatedGroups.has(groupKey) : collapsedGroups.has(groupKey)
                      return (
                        <Fragment key={groupKey}>
                          <li className="sidebar-nav-subsection">
                            <button type="button" aria-expanded={!collapsed} onClick={() => federatedSection ? toggleFederatedGroup(groupKey) : toggleGroup(groupKey)}>
                            {collapsed ? <AngleRightIcon /> : <AngleDownIcon />}
                            {sidebarGroups[groupID]}
                          </button>
                        </li>
                        {!collapsed && groupDashboards.map(db => (
                          <NavItem
                            key={db.auto_id}
                            itemId={db.dashboard_id}
                            isActive={activeDashboard === db.dashboard_id}
                            onClick={() => onDashboardSelect(db.dashboard_id)}
                            icon={<DashboardIcon name={db.icon} />}
                          >
                            {db.title}
                          </NavItem>
                        ))}
                      </Fragment>
                    )
                  })}
                </Fragment>
              )
            })}
          </NavList>
        </Nav>
        {dashboards.length === 0 && (
          <div className="sidebar-empty">
            Select an organization, product, or team to see available dashboards
          </div>
        )}
      </div>
      <div className="sidebar-footer">
        {(testMode || isAdmin) && (
          <div className="sidebar-footer__badges">
            {testMode && <span className="sidebar-badge sidebar-badge--test">Test Mode</span>}
            {isAdmin && <span className="sidebar-badge sidebar-badge--admin">Admin</span>}
          </div>
        )}
        <div className="sidebar-footer__user">
          <UserIcon />
          <span className="sidebar-footer__username">{username || 'User'}</span>
          {onLogout && (
            <button className="sidebar-footer__settings" aria-label="Log out" onClick={onLogout}>
              <SignOutAltIcon />
            </button>
          )}
          <button className="sidebar-footer__settings" aria-label="Settings" onClick={onSettingsClick}>
            <CogIcon />
          </button>
        </div>
      </div>
    </div>
  )
}
