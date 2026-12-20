// #65 spike probe: the same checks against each prototype (projects "a" and "c").
// It measures more than it gates: most checks are soft, so one run reports everything.
// Results go to spike/probe-results/<project>.json and the console.
import { test, expect, type Page, type Locator } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import fs from 'node:fs'
import path from 'node:path'

type Result = Record<string, unknown>
const results: Record<string, Result> = {}
let externalRequests: string[] = []

function record(key: string, value: unknown) {
  const p = test.info().project.name
  results[p] ??= {}
  results[p][key] = value
}

test.afterAll(async ({}, info) => {
  const p = info.project.name
  const out = path.join(import.meta.dirname, '..', 'probe-results')
  fs.mkdirSync(out, { recursive: true })
  fs.writeFileSync(path.join(out, `${p}.json`), JSON.stringify(results[p] ?? {}, null, 2))
  console.log(`\n=== probe results: prototype ${p.toUpperCase()} ===\n${JSON.stringify(results[p] ?? {}, null, 2)}`)
})

const proto = () => test.info().project.name as 'a' | 'c'
const rowSel = () => (proto() === 'a' ? 'table.grid tbody tr' : '.ag-row:not(.ag-row-pinned)')

function row(page: Page, id: string): Locator {
  return proto() === 'a'
    ? page.locator(`table.grid tbody tr[data-row="${id}"]`)
    : page.locator(`.ag-row:not(.ag-row-pinned)[row-id="${id}"]`)
}
function cell(page: Page, id: string, field: string): Locator {
  return row(page, id).locator(`[data-col="${field}"], [col-id="${field}"]`).first()
}
// AG Grid only keeps the rows near the viewport in the DOM, so a test must scroll a row
// into the DOM before it can find it. Today's table renders every row.
async function reveal(page: Page, id: string): Promise<void> {
  if (proto() === 'a') return
  // A test hook in prototype C (window.__agGridApi) scrolls the row to the middle of the grid
  await page.evaluate((rid) => {
    const api = (window as unknown as { __agGridApi?: { getRowNode: (id: string) => unknown; ensureNodeVisible: (n: unknown, p: string) => void } }).__agGridApi
    const node = api?.getRowNode(rid)
    if (api && node) api.ensureNodeVisible(node, 'middle')
  }, id)
  await page.waitForTimeout(150)
  if ((await row(page, id).count()) > 0) return
  await page.locator('.ag-root-wrapper').hover()
  await page.mouse.wheel(0, -100000)
  for (let i = 0; i < 60 && (await row(page, id).count()) === 0; i++) {
    await page.mouse.wheel(0, 400)
    await page.waitForTimeout(60)
  }
}
async function at(page: Page, id: string, field: string): Promise<Locator> {
  await reveal(page, id)
  return cell(page, id, field)
}
function rowByText(page: Page, text: string): Locator {
  return page.locator(rowSel(), { hasText: text }).first()
}
function money(s: string): number | null {
  const t = s.replace(/[$,\s]/g, '')
  if (!t) return null
  const neg = t.startsWith('-') || t.startsWith('(')
  const n = Number(t.replace(/[-()]/g, ''))
  return neg ? -n : n
}
async function balanceOf(page: Page, id: string): Promise<number | null> {
  await reveal(page, id)
  return money(await cell(page, id, 'balance').innerText())
}
async function position(page: Page, id: string): Promise<number> {
  if (proto() === 'a') {
    return page.locator('table.grid tbody tr[data-row]').evaluateAll(
      (trs, rid) => trs.filter((t) => t.getAttribute('data-row') !== 'opening').findIndex((t) => t.getAttribute('data-row') === rid),
      id,
    )
  }
  await reveal(page, id)
  const v = await row(page, id).first().getAttribute('row-index')
  return v == null ? -1 : Number(v)
}
async function focusedCol(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const el = document.activeElement?.closest('[data-col],[col-id]')
    return el?.getAttribute('data-col') ?? el?.getAttribute('col-id') ?? null
  })
}
// The first blank display row's id, from the prototypes' test hook
async function firstBlank(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const st = (window as unknown as { __spikeStore?: { displayRows: { kind: string; id: string }[] } }).__spikeStore
    const blanks = st?.displayRows.filter((r) => r.kind === 'blank') ?? []
    return blanks.length ? blanks[st && (st as unknown as { order: string }).order === 'newest' ? blanks.length - 1 : 0].id : null
  })
}
const auditCount = (page: Page) => page.locator('.audit li').count()
const auditText = (page: Page) => page.locator('.audit').innerText()

async function open(page: Page, entries = 60) {
  externalRequests = []
  page.on('request', (r) => {
    const u = new URL(r.url())
    if (!['127.0.0.1', 'localhost'].includes(u.hostname) && u.protocol !== 'data:') externalRequests.push(r.url())
  })
  const consoleErrors: string[] = []
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') consoleErrors.push(m.text().slice(0, 300)) })
  page.on('pageerror', (e) => consoleErrors.push('pageerror: ' + e.message.slice(0, 300)))
  await page.goto(`/${proto()}/?entries=${entries}`)
  try {
    await expect(cell(page, 'tx-1', 'description')).toBeVisible()
  } catch (err) {
    const diag = await page.evaluate(() => ({
      agRows: document.querySelectorAll('.ag-row').length,
      centerContainers: document.querySelectorAll('.ag-center-cols-container').length,
      firstRow: document.querySelector('.ag-row')?.outerHTML.slice(0, 600) ?? null,
      rootHeight: (document.querySelector('.ag-root-wrapper') as HTMLElement | null)?.offsetHeight ?? null,
      body: document.body.innerText.slice(0, 400),
    }))
    console.log('OPEN DIAG', JSON.stringify({ diag, consoleErrors }, null, 2))
    throw err
  }
}

test.afterEach(async () => {
  const prev = (results[proto()]?.externalRequests as string[] | undefined) ?? []
  record('externalRequests', [...prev, ...externalRequests])
})

test('1 spreadsheet entry: type into a blank row, smart Tab skips, autosave, engine balance', async ({ page }) => {
  await open(page)
  const before = await balanceOf(page, 'tx-60')
  await (await at(page, (await firstBlank(page))!, 'description')).click()
  await page.keyboard.type('Probe coffee')
  await page.keyboard.press('Tab')
  await page.waitForTimeout(200)
  const afterDescription = await focusedCol(page)
  await page.keyboard.press('Tab')
  await page.waitForTimeout(200)
  const afterStatus = await focusedCol(page)
  await page.keyboard.type('4.50')
  await page.keyboard.press('Tab')
  await page.waitForTimeout(200)
  const afterDebit = await focusedCol(page)
  await page.keyboard.press('Escape')

  const created = rowByText(page, 'Probe coffee')
  await expect.soft(created).toBeVisible()
  const newBalance = money(await created.locator('[data-col="balance"], [col-id="balance"]').first().innerText().catch(() => ''))
  record('entry', {
    tabAfterDescription: afterDescription, tabAfterStatus: afterStatus, tabAfterDebit: afterDebit,
    expected: 'status, debit, notes (Credit skipped because Debit has a value)',
    balanceBefore: before, newRowBalance: newBalance,
    balanceOk: before != null && newBalance != null && Math.abs(before - 4.5 - newBalance) < 0.005,
    audit: (await auditText(page)).split('\n').slice(1, 6),
  })
  expect.soft(afterDescription).toBe('status')
  expect.soft(afterStatus).toBe('debit')
  expect.soft(afterDebit).toBe('notes')
})

test('2 move rows: cut and paste (and drag where offered), closing balance unchanged', async ({ page }) => {
  await open(page)
  const final = await balanceOf(page, 'tx-60')
  const tx1Before = await balanceOf(page, 'tx-1')
  await (await at(page, 'tx-3', 'description')).click()
  await page.keyboard.press('Control+x')
  await (await at(page, 'tx-1', 'description')).click()
  await page.keyboard.press('Control+v')
  await page.waitForTimeout(300)
  const cutPaste = {
    positions: { 'tx-3': await position(page, 'tx-3'), 'tx-1': await position(page, 'tx-1'), 'tx-2': await position(page, 'tx-2') },
    finalBalanceUnchanged: (await balanceOf(page, 'tx-60')) === final,
    tx1BalanceChanged: (await balanceOf(page, 'tx-1')) !== tx1Before,
  }
  record('cutPaste', cutPaste)
  expect.soft(cutPaste.positions['tx-3']).toBe(0)
  expect.soft(cutPaste.finalBalanceUnchanged).toBe(true)

  if (proto() === 'a') {
    // Select a whole row by its row number, copy it and paste it above another
    await row(page, 'tx-5').locator('th.gutter button').click()
    const rowSelected = ((await row(page, 'tx-5').getAttribute('class')) ?? '').includes('selected')
    await page.keyboard.press('Control+c')
    await (await at(page, 'tx-1', 'description')).click()
    await page.keyboard.press('Control+v')
    await page.waitForTimeout(300)
    const metaAfter = await page.locator('.meta').innerText()
    const audit = await auditText(page)
    record('copyPaste', { rowSelectedByNumber: rowSelected, metaAfter, copyLogged: audit.includes('onCreate (copy)'), finalBalanceChanged: (await balanceOf(page, 'tx-60')) !== final })
    expect.soft(metaAfter).toContain('61 entries')
  } else {
    record('copyPaste', { built: false })
  }

  if (proto() === 'c') {
    await reveal(page, 'tx-6')
    const handle = row(page, 'tx-6').locator('.ag-drag-handle, .ag-row-drag').first()
    const targetPos = await position(page, 'tx-2')
    let drag: Result = { offered: await handle.count() > 0 }
    if (drag.offered) {
      await handle.dragTo(cell(page, 'tx-2', 'description'))
      await page.waitForTimeout(300)
      drag = { ...drag, tx6PositionAfter: await position(page, 'tx-6'), tx2PositionBefore: targetPos, finalBalanceUnchanged: (await balanceOf(page, 'tx-60')) === final }
    }
    record('drag', drag)
  } else {
    record('drag', { offered: false, note: 'not built in prototype A; would be our own code' })
  }
})

test('3 sort is a view: balances unchanged, moves blocked, blank rows return after clearing', async ({ page }) => {
  await open(page)
  const b10 = await balanceOf(page, 'tx-10')
  const header = proto() === 'a'
    ? page.locator('th button.sort', { hasText: 'Description' })
    : page.locator('.ag-header-cell[col-id="description"] .ag-header-cell-label')
  await header.click()
  await page.waitForTimeout(600)
  const notice = await page.getByText('Sort or filter is on').isVisible()
  const b10Sorted = await balanceOf(page, 'tx-10')
  const auditBefore = await auditCount(page)
  await (await at(page, 'tx-10', 'description')).click()
  await page.keyboard.press('Control+x')
  await (await at(page, 'tx-20', 'description')).click()
  await page.keyboard.press('Control+v')
  const moveBlocked = (await auditCount(page)) === auditBefore
  await header.click()
  await header.click()
  await page.waitForTimeout(300)
  const cleared = !(await page.getByText('Sort or filter is on').isVisible())
  const blankBack = (await firstBlank(page)) != null
  record('sortView', { noticeShown: notice, balanceUnchanged: b10 === b10Sorted, moveBlocked, clearedAfterThreeClicks: cleared, blankRowsBack: blankBack })
  expect.soft(b10Sorted).toBe(b10)
  expect.soft(moveBlocked).toBe(true)
})

test('4 filter is a view: only matching rows, real balances', async ({ page }) => {
  await open(page)
  const grocery = rowByText(page, 'Corner Grocery')
  const id = (await grocery.getAttribute('data-row')) ?? (await grocery.getAttribute('row-id'))
  const before = id ? await balanceOf(page, id) : null
  const input = proto() === 'a'
    ? page.getByLabel('Filter Description')
    : page.getByLabel('Description Filter Input')
  // Start from a selected cell, then type into the filter one key at a time, the way a person does
  await (await at(page, 'tx-3', 'description')).click()
  await input.click()
  await page.keyboard.type('Grocery', { delay: 40 })
  await page.waitForTimeout(800)
  const filterValueKept = (await input.inputValue()) === 'Grocery'
  const noSaves = !(await auditText(page)).includes('onSave')
  const texts = (await page.locator(rowSel()).allInnerTexts()).filter((t) => t.trim() !== '')
  const allMatch = texts.length > 0 && texts.every((t) => t.includes('Grocery'))
  const after = id ? await balanceOf(page, id) : null
  record('filterView', { filterValueKept, noSaves, sample: texts.slice(0, 4).map((t) => t.replace(/\s+/g, ' ').slice(0, 80)), visibleRows: texts.length, allMatch, balanceUnchanged: before === after, blankRowsHidden: (await firstBlank(page)) == null })
  expect.soft(allMatch).toBe(true)
  expect.soft(after).toBe(before)
  expect.soft(filterValueKept).toBe(true)
})

test('5 newest first (#62): order flips, blanks on top, same balances', async ({ page }) => {
  await open(page)
  const b = await balanceOf(page, 'tx-60')
  await page.getByLabel('Register order').selectOption('newest')
  await page.waitForTimeout(300)
  const r = {
    tx60BeforeTx59: (await position(page, 'tx-60')) < (await position(page, 'tx-59')),
    blankAboveEntries: (await position(page, (await firstBlank(page))!)) < (await position(page, 'tx-60')),
    balanceUnchanged: (await balanceOf(page, 'tx-60')) === b,
  }
  record('newestFirst', r)
  expect.soft(r.tx60BeforeTx59).toBe(true)
  expect.soft(r.balanceUnchanged).toBe(true)
})

test('6 read-only: void rows and a locked month take no edits', async ({ page }) => {
  await open(page)
  const n = await auditCount(page)
  await (await at(page, 'tx-8', 'description')).dblclick()
  await page.keyboard.type('zz')
  await page.keyboard.press('Enter')
  const voidReadOnly = (await auditCount(page)) === n && !(await (await at(page, 'tx-8', 'description')).innerText()).includes('zz')
  await page.getByLabel('Locked month').check()
  await (await at(page, 'tx-5', 'description')).dblclick()
  await page.keyboard.type('zz')
  await page.keyboard.press('Enter')
  const lockedReadOnly = (await auditCount(page)) === n
  record('readOnly', { voidReadOnly, lockedReadOnly })
  expect.soft(voidReadOnly).toBe(true)
  expect.soft(lockedReadOnly).toBe(true)
})

test('7 status menu saves through onSave', async ({ page }) => {
  await open(page)
  const c = await at(page, 'tx-12', 'status')
  let opened = false
  if (proto() === 'a') {
    await c.click()
    await page.keyboard.press('Enter')
    const sel = c.locator('select')
    opened = await sel.isVisible()
    if (opened) { await sel.selectOption('void'); await page.keyboard.press('Enter') }
  } else {
    await c.dblclick()
    await page.locator('[role="combobox"][aria-label="Status"]').click().catch(() => {})
    await page.waitForTimeout(200)
    const opt = page.getByRole('option', { name: 'Void', exact: true })
    opened = await opt.isVisible().catch(() => false)
    if (opened) await opt.click()
    else console.log('STATUS EDITOR DIAG', await row(page, 'tx-12').first().innerHTML().catch(() => ''), await page.locator('.ag-popup').innerHTML().catch(() => 'no popup'))
    await page.keyboard.press('Enter')
  }
  await page.waitForTimeout(300)
  const audit = await auditText(page)
  record('statusMenu', { opened, voidCalled: audit.includes('onVoid tx-12'), struckThrough: (await row(page, 'tx-12').getAttribute('class'))?.includes('void') ?? false })
  expect.soft(audit).toContain('onVoid tx-12')
})

test('8 rows: 250 to start, grow by 50, and how many sit in the DOM', async ({ page }) => {
  await open(page)
  const domBefore = await page.locator(rowSel()).count()
  await page.getByRole('button', { name: 'Add 50 rows' }).click()
  await page.waitForTimeout(300)
  const domAfter = await page.locator(rowSel()).count()
  const meta = await page.locator('.meta').innerText()
  record('rows', { meta, domRowsAt250: domBefore, domRowsAt300: domAfter, note: 'fewer DOM rows than display rows means the grid virtualizes: off-screen rows must be scrolled into view before a test can find them' })
  expect.soft(meta).toContain('300 display rows')
})

test('9 accessibility: axe scan of the grid', async ({ page }) => {
  await open(page)
  const res = await new AxeBuilder({ page }).include(proto() === 'a' ? 'table.grid' : '.ag-root-wrapper').analyze()
  record('axe', {
    violations: res.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.length })),
    passes: res.passes.length,
    gridRole: await page.locator('[role="grid"]').count(),
  })
})

test('10 performance at 220 entries (250 display rows), production build', async ({ page }) => {
  await open(page, 220)
  const firstRender = await page.evaluate(() => {
    const m = performance.getEntriesByName('spike-mount-start')[0]
    return Math.round(performance.now() - (m?.startTime ?? 0))
  })
  // Keystroke-to-next-frame while typing into a cell editor
  await (await at(page, 'tx-5', 'notes')).click()
  await page.keyboard.press('Enter')
  await page.evaluate(() => {
    const w = window as unknown as { __lat: number[] }
    w.__lat = []
    document.addEventListener('keydown', () => {
      const t = performance.now()
      requestAnimationFrame(() => setTimeout(() => w.__lat.push(performance.now() - t), 0))
    }, { capture: true })
  })
  await page.keyboard.type('typing latency probe text', { delay: 30 })
  await page.waitForTimeout(300)
  const lat = await page.evaluate(() => (window as unknown as { __lat: number[] }).__lat.sort((a, b) => a - b))
  const pct = (p: number) => Math.round(lat[Math.min(lat.length - 1, Math.floor(lat.length * p))] ?? -1)
  await page.keyboard.press('Escape')
  const t0 = Date.now()
  await page.getByRole('button', { name: 'Add 50 rows' }).click()
  await page.waitForTimeout(50)
  record('performance', {
    msFromMountToFirstRowVisible: firstRender,
    keystrokeToFrameMs: { median: pct(0.5), p95: pct(0.95), samples: lat.length },
    grow50RowsMs: Date.now() - t0 - 50,
  })
})
