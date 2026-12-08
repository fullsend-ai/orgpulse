import assert from 'node:assert/strict'
import { test } from 'node:test'
import { TABBABLE_SELECTOR, tabWrapTarget, tabbableWithin } from '../../web/patternfly/src/charts/rfeJourneyFocus.ts'

class FakeElement {
  constructor(tagName, { attrs = {}, tabbable = false } = {}, children = []) {
    this.tagName = tagName
    this.attrs = attrs
    this.tabbable = tabbable
    this.children = children
    this.parentElement = null
    children.forEach(child => { child.parentElement = this })
  }
  hasAttribute(name) { return name in this.attrs }
  contains(other) { return other === this || this.children.some(child => child.contains(other)) }
  querySelectorAll() {
    const found = []
    const walk = node => node.children.forEach(child => { if (child.tabbable) found.push(child); walk(child) })
    walk(this)
    return found
  }
}

function dialog(open) {
  const close = new FakeElement('BUTTON', { tabbable: true })
  const hiddenInnerLink = new FakeElement('A', { tabbable: true })
  const summary = new FakeElement('SUMMARY', { tabbable: true })
  const link = new FakeElement('A', { tabbable: true })
  const details = new FakeElement('DETAILS', { attrs: open ? { open: '' } : {} }, [summary, new FakeElement('DIV', {}, [link])])
  const nested = new FakeElement('DETAILS', {}, [new FakeElement('SUMMARY', { tabbable: true }), hiddenInnerLink])
  const root = new FakeElement('ASIDE', {}, [new FakeElement('HEADER', {}, [close]), details, ...(open ? [nested] : [])])
  return { root, close, summary, link, details }
}

test('tab order includes summary controls and the selector matches them', () => {
  assert.match(TABBABLE_SELECTOR, /(^|, )summary(,|$)/)
})

test('closed details contribute only their summary to the tab order', () => {
  const { root, close, summary } = dialog(false)
  assert.deepEqual(tabbableWithin(root), [close, summary])
})

test('open details contribute summary and content', () => {
  const { root, close, summary, link } = dialog(true)
  assert.deepEqual(tabbableWithin(root).slice(0, 3), [close, summary, link])
})

test('forward and backward Tab wrap with details closed', () => {
  const { root, close, summary } = dialog(false)
  assert.equal(tabWrapTarget(root, summary, false), close)
  assert.equal(tabWrapTarget(root, close, true), summary)
  assert.equal(tabWrapTarget(root, close, false), null)
  assert.equal(tabWrapTarget(root, summary, true), null)
})

test('forward and backward Tab wrap with details open', () => {
  const { root, close, summary, link } = dialog(true)
  const last = tabbableWithin(root).at(-1)
  assert.notEqual(last, summary)
  assert.equal(tabWrapTarget(root, last, false), close)
  assert.equal(tabWrapTarget(root, close, true), last)
  assert.equal(tabWrapTarget(root, summary, false), null)
  assert.equal(tabWrapTarget(root, link, false), null)
})

test('an empty dialog is not trapped', () => {
  assert.equal(tabWrapTarget(new FakeElement('ASIDE'), null, false), null)
})
