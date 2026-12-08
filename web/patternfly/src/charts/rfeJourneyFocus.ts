export const TABBABLE_SELECTOR = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])'

function isRendered(element: Element, root: Element): boolean {
  for (let node = element.parentElement; node && node !== root; node = node.parentElement) {
    if (node.hasAttribute('hidden')) return false
    if (node.tagName === 'DETAILS' && !node.hasAttribute('open')) {
      const summary = Array.from(node.children).find(child => child.tagName === 'SUMMARY')
      if (!summary || !summary.contains(element)) return false
    }
  }
  return true
}

export function tabbableWithin(root: Element): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(TABBABLE_SELECTOR)).filter(element => isRendered(element, root))
}

export function tabWrapTarget(root: Element, active: Element | null, backwards: boolean): HTMLElement | null {
  const tabbable = tabbableWithin(root)
  if (!tabbable.length) return null
  const first = tabbable[0]
  const last = tabbable[tabbable.length - 1]
  if (backwards && active === first) return last
  if (!backwards && active === last) return first
  return null
}
