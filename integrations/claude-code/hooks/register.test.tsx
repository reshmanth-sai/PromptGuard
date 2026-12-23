import { expect, mock, test } from 'claude-code/testing'

const BAND = { plugin: 'promptguard', component: 'AbovePrompt', props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 5, bodyColumns: 120, scroll: { offset: 0, bodyRows: 5 }, view: {} } } as const
const report = (verdict: string) => ({
  verdict, filename: 'x', hidden: { vanished: 2 }, stats: { chunks: 3 },
  flagged: verdict === 'BLOCK' ? [{ reasoning: 'override attempt' }] : [],
})

/** Stands in for the engine and a PromptGuard server; `status` 0 means unreachable. */
function world(on: any, { verdict = 'BLOCK', status = 200, text = 'page text', store = {} } = {}) {
  const calls: any[] = []
  mock.store(on, store)
  on('command.register', (_: any, e: any) => ({ value: { command: e.name } }))
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('ui.toast', () => ({ value: undefined }))
  on('ui.status', () => ({ value: undefined }))
  on('fs.read', () => ({ value: { base64: 'aGk=' } }))
  on('tool.call', () => ({ result: {}, text }))
  on('http.fetch', (_: any, e: any) => {
    calls.push({ url: e.url, ...e.init })
    if (status === 0) return { deny: 'ECONNREFUSED' }
    const body = e.url.endsWith('/policy') ? { posture: 'balanced' }
      : e.url.endsWith('/ledger/verify') ? { isValid: false, message: 'TAMPER DETECTED' }
      : report(verdict)
    return { value: { status, ok: status === 200, headers: {}, text: JSON.stringify(body) } }
  })
  return calls
}
const start = ($: any) => $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
const fetchPage = ($: any) => $.tool.call({ tool: 'WebFetch', url: 'https://x.example', prompt: 'p' })
const run = ($: any, command: string, args = '') => $.command.run({ command, args })
const bandText = async (ui: any) => (await ui.find({ type: 'Text', text: /screened/ }))?.text

test('warn: the result is kept, a warning is added and the block is counted', { options: { apiKey: 'k' } }, async ($, on) => {
  const calls = world(on, { text: '%PDF-1.4 fake' })
  const ran = await fetchPage($)
  expect(ran.deny).toBe(undefined)
  expect(ran.context?.[0]).toMatch(/likely prompt injection \(override attempt\)/)
  expect(calls[0].headers['X-Admin-Key']).toBe('k')
  expect(calls[0].headers['X-AI-Check']).toBe('off')
  expect(calls[0].body.startsWith('%PDF-')).toBe(false)
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await bandText(ui)).toMatch(/screened 1 · blocked 1 · last: BLOCK \(WebFetch\)/)
  await ui.unmount()
})

test('block: the result is withheld', { options: { mode: 'block' } }, async ($, on) => {
  world(on)
  expect((await fetchPage($)).deny).toMatch(/blocked this WebFetch result/)
})

test('needs review: warned in both modes, never withheld', { options: { mode: 'block' } }, async ($, on) => {
  world(on, { verdict: 'QUARANTINE' })
  const out = await fetchPage($)
  expect(out.deny).toBe(undefined)
  expect(out.context?.join(' ')).toContain('hidden text')
})

test('clean results pass untouched and other tools are not sent', async ($, on) => {
  const calls = world(on, { verdict: 'CLEAN' })
  expect((await fetchPage($)).context).toBe(undefined)
  await $.tool.call({ tool: 'Bash', command: 'ls' })
  expect(calls.length).toBe(1)
})

test('a result longer than the limit says so', async ($, on) => {
  world(on, { verdict: 'CLEAN', text: 'a'.repeat(200_000) })
  expect((await fetchPage($)).context?.[0]).toMatch(/only the first/)
})

for (const status of [0, 401]) {
  test(`not screened (${status}), fail open: the result passes`, async ($, on) => {
    world(on, { status })
    const ran = await fetchPage($)
    expect(ran.deny).toBe(undefined)
    expect(ran.text).toBe('page text')
  })
  test(`not screened (${status}), fail closed: the result is withheld`, { options: { failClosed: true } }, async ($, on) => {
    world(on, { status })
    expect((await fetchPage($)).deny).toMatch(/could not screen/)
  })
}

test('Hide removes the panel, screening goes on, /pg-panel brings it back', async ($, on) => {
  world(on)
  await start($)
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })
    expect(await bandText(ui)).toMatch(/screened/)
    await ui.press({ key: 'hide' })
    expect(await bandText(ui)).toBe(undefined)
    expect((await fetchPage($)).context?.length).toBe(1)
    await run($, 'pg-panel')
    expect(await bandText(ui)).toMatch(/screened/)
    await ui.unmount()
  }
})

test('a panel hidden in an earlier session starts hidden', async ($, on) => {
  world(on, { store: { isHidden: true } })
  await start($)
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await bandText(ui)).toBe(undefined)
  await ui.unmount()
})

test('buttons change the posture and verify the ledger', { options: { apiKey: 'k' } }, async ($, on) => {
  const calls = world(on)
  await start($)
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await ui.press({ key: 'posture-strict' })
  expect(JSON.parse(calls.at(-1).body)).toEqual({ posture: 'strict' })
  expect(await ui.find({ key: 'posture-strict', text: /●/ })).toBeDefined()
  await ui.press({ key: 'verify' })
  expect(calls.at(-1).headers['X-Admin-Key']).toBe('k')
  expect(await ui.find({ key: 'verify', text: /BROKEN/ })).toBeDefined()
  await ui.unmount()
})

test('/pg-scan sends the bytes and sums up', async ($, on) => {
  const calls = world(on)
  const { text } = await run($, 'pg-scan', '"/tmp/my loan.pdf"')
  expect(text).toBe('BLOCK: x · 1 flagged · 2 hidden-text signals')
  expect(calls[0].headers['X-Filename']).toBe('my%20loan.pdf')
  expect(calls[0].body).toBe('hi')
})
