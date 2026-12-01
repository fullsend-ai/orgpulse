import type { Dashboard } from './api'

export const SYSTEM_FULLSEND_DASHBOARD_ID = 'system-fullsend'

export interface DashboardDropdown {
  label: string
  reference: string
  options: Array<{ key: string; value: string }>
}

export function dashboardDropdowns(config: unknown): DashboardDropdown[] {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return []
  const dropdowns = (config as Record<string, unknown>).dropdowns
  if (!Array.isArray(dropdowns)) return []
  return dropdowns.flatMap(dropdown => {
    if (!dropdown || typeof dropdown !== 'object' || Array.isArray(dropdown)) return []
    const { label, reference, options } = dropdown as Record<string, unknown>
    if (typeof label !== 'string' || !label || typeof reference !== 'string' || !reference || !Array.isArray(options)) return []
    const validOptions = options.flatMap(option => {
      if (!option || typeof option !== 'object' || Array.isArray(option)) return []
      const { key, value } = option as Record<string, unknown>
      return typeof key === 'string' && key && typeof value === 'string' ? [{ key, value }] : []
    })
    return validOptions.length > 0 ? [{ label, reference, options: validOptions }] : []
  })
}

export function dashboardDropdownDefaultValue(dropdown: DashboardDropdown): string {
  return dropdown.options.find(option => option.key === 'all')?.key || dropdown.options[0].key
}

export function dashboardDropdownValue(dropdown: DashboardDropdown, value: string | undefined): string {
  return dropdown.options.find(option => option.key === value)?.key || dashboardDropdownDefaultValue(dropdown)
}

export function isSystemDashboard(dashboard: Dashboard | undefined): boolean {
  return dashboard?.owner_type === 'system'
}

export function isSystemFullsendDashboard(dashboard: Dashboard | undefined): boolean {
  return dashboard?.type === 'system-fullsend'
}
