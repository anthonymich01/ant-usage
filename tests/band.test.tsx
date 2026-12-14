import { expect, mock, test } from 'claude-code/testing'

const NOW = Date.parse('2026-12-15T12:00:00Z')

const BAND = {
  plugin: 'ant-usage',
  component: 'AbovePrompt',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 10,
    bodyColumns: 120,
    scroll: { offset: 0, bodyRows: 10 },
    view: {},
  },
} as const

const RATE_LIMITS = [
  { kind: 'five_hour', percentUsed: 23.5, resetsAt: '2026-12-15T15:12:00Z' },
  { kind: 'seven_day', percentUsed: 81, resetsAt: '2026-12-17T16:00:00Z' },
]

test('the band colours plan usage and context fill toward compaction', async ($, on) => {
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('clock.now', () => ({ value: NOW }))
  on('clock.every', () => ({ value: undefined }))
  on('session.usage', () => ({
    value: {
      startedAt: NOW,
      rateLimits: [],
      context: {
        tokens: 140_000,
        window: 200_000,
        percent: 70,
        breakdown: { isAutoCompactEnabled: true, autoCompactThreshold: 150_000 } as never,
      },
    },
  }))
  on('session.measure', () => ({ changed: ['rateLimits'] }))

  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await $.session.measure({
    context: { tokens: 140_000, window: 200_000, percent: 70 },
    rateLimits: RATE_LIMITS,
    changed: ['rateLimits', 'context'],
  })

  const GREEN = '#3fb950'
  const ORANGE = '#e8822e'
  const RED = '#e5484d'

  for (const surface of ['vscode', 'terminal'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })
    const texts = (await ui.findAll({ type: 'Text' })).map(found => found.text)
    const percentColors = (await ui.findAll({ type: 'Text', text: /%$/ })).map(found => found.props.color)
    expect(percentColors).toEqual([GREEN, ORANGE, RED])

    if (surface === 'vscode') {
      expect(texts).toEqual(['5h', '24%', '3h 12m', '7d', '81%', '2d 4h', 'ctx', '93%'])

      const svgs = await ui.findAll({ type: 'Svg' })
      expect(svgs.map(svg => svg.props.alt)).toEqual([
        '5h 24% used',
        'resets in',
        '7d 81% used',
        'resets in',
        'context 93% full toward auto-compaction',
      ])
      expect(String(svgs[0]?.props.source)).toContain('width="17"')

      const ring = String(svgs[4]?.props.source)
      expect(ring).toContain(RED)
      const [, arc, circumference] = ring.match(/stroke-dasharray="([\d.]+) ([\d.]+)"/) ?? []
      expect(Math.round((Number(arc) / Number(circumference)) * 100)).toBe(93)
    } else {
      expect(texts).toEqual(['5h', '24%', 'resets in 3h 12m', '7d', '81%', 'resets in 2d 4h', 'ctx', '93%'])

      const fills = (await ui.findAll({ type: 'Box' })).map(found => found.props.backgroundColor).filter(Boolean)
      expect(fills).toEqual([GREEN, 'subtle', ORANGE, 'subtle', RED, 'subtle'])
    }

    await ui.unmount()
  }
})

test('the band stays out of the way before any figures arrive', async ($, on) => {
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)

    return <Text>engine</Text>
  })

  const ui = await $.ui.mount({ ...BAND, surface: 'vscode' })

  expect((await ui.find({ type: 'Text' }))?.text).toBe('engine')
  await ui.unmount()
})

test('a new chat shows the saved plan windows and an empty context before its first reply', async ($, on) => {
  mock.store(on, {
    lastWindows: [
      { kind: 'five_hour', percentUsed: 64, resetsAt: '2026-12-15T11:00:00Z' },
      { kind: 'seven_day', percentUsed: 81, resetsAt: '2026-12-17T16:00:00Z' },
    ],
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('clock.now', () => ({ value: NOW }))
  on('clock.every', () => ({ value: undefined }))
  on('session.usage', () => ({ value: { startedAt: NOW, rateLimits: [], context: { window: 200_000 } } }))
  on('session.measure', () => ({ changed: ['context'] }))

  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await $.session.measure({ context: { window: 200_000 }, rateLimits: [], changed: ['context'] })

  const ui = await $.ui.mount({ ...BAND, surface: 'vscode' })
  const texts = (await ui.findAll({ type: 'Text' })).map(found => found.text)
  // The 5h window reset an hour ago, so it has started over.
  expect(texts).toEqual(['5h', '0%', '7d', '81%', '2d 4h', 'ctx', '0%'])
  await ui.unmount()
})

test('fresh plan windows are saved for the next session', async ($, on) => {
  const saved: unknown[] = []
  on('store.set', (_, e) => (saved.push(e), { value: undefined }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('clock.now', () => ({ value: NOW }))
  on('clock.every', () => ({ value: undefined }))
  on('session.usage', () => ({ value: { startedAt: NOW, rateLimits: [], context: { window: 200_000 } } }))
  on('session.measure', () => ({ changed: ['rateLimits'] }))

  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await $.session.measure({ context: { window: 200_000 }, rateLimits: RATE_LIMITS, changed: ['rateLimits'] })

  expect(saved).toEqual([expect.objectContaining({ key: 'lastWindows', value: RATE_LIMITS })])
})
