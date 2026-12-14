import { atom, read, update } from 'claude-code'
import type { ElementTable, EngineInterface, Register, RenderElement, RenderSurface, SessionRateLimit } from 'claude-code'

import type { ContextFill, UsageReading, UsageWindow } from '../types'

const reading = atom({ plugin: 'ant-usage', key: 'reading' } as const, null)
const now = atom({ plugin: 'ant-usage', key: 'now' } as const, 0)

const WINDOW_LABELS: Record<string, string> = { five_hour: '5h', seven_day: '7d' }
const BAR_PX = { width: 72, height: 6 }
const BAR_CELLS = 10
const TRACK_COLOR = '#8b8b8b40'
const RING = { size: 14, stroke: 2.5, trackColor: '#8b8b8b66' }
const ICON = { size: 12, color: '#8b8b8b' }
const MINUTE = 60_000
/** The `$.store` key holding the last plan windows seen, shared by every session. */
const LAST_WINDOWS_KEY = 'lastWindows'

/** The surface's elements, and its Svg where it draws one (the terminal does not). */
type Meter = { table: ElementTable<RenderSurface>; Svg: ElementTable<'vscode'>['Svg'] | null }

/** Usage at or above each floor takes that colour: green, yellow, orange, red. */
const SEVERITY_SCALE = [
  { floor: 90, color: '#e5484d' },
  { floor: 75, color: '#e8822e' },
  { floor: 50, color: '#d4b02a' },
  { floor: 0, color: '#3fb950' },
] as const

/**
 * The colour for how much of a limit is used.
 */
function severityColor(percent: number): string {
  return (SEVERITY_SCALE.find(step => percent >= step.floor) ?? SEVERITY_SCALE[3]).color
}

/**
 * The share of a bar to fill for a percentage, clamped to 0–1.
 */
function fillFraction(percent: number): number {
  return Math.min(1, Math.max(0, percent / 100))
}

/**
 * A thin rounded bar as SVG markup: a faint track with a coloured fill.
 */
function barSvg(percent: number, color: string): string {
  const { width, height } = BAR_PX
  const radius = height / 2
  const fill = Math.round(fillFraction(percent) * width)
  const fillRect = fill > 0 ? `<rect width="${Math.max(fill, height)}" height="${height}" rx="${radius}" fill="${color}"/>` : ''

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="${width}" height="${height}" rx="${radius}" fill="${TRACK_COLOR}"/>${fillRect}</svg>`
}

/**
 * A ring gauge as SVG markup: a grey circle with a coloured arc that sweeps
 * clockwise from the top, a quarter of the way round at 25%.
 */
function ringSvg(percent: number, color: string): string {
  const { size, stroke, trackColor } = RING
  const center = size / 2
  const radius = (size - stroke) / 2
  const circumference = 2 * Math.PI * radius
  const arc = fillFraction(percent) * circumference
  const circle = (paint: string, extra = '') =>
    `<circle cx="${center}" cy="${center}" r="${radius}" fill="none" stroke="${paint}" stroke-width="${stroke}"${extra}/>`
  const arcCircle =
    arc > 0
      ? circle(color, ` stroke-dasharray="${arc.toFixed(2)} ${circumference.toFixed(2)}" transform="rotate(-90 ${center} ${center})"`)
      : ''

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">${circle(trackColor)}${arcCircle}</svg>`
}

/**
 * A small clock face as SVG markup, for the time to a reset.
 */
function clockSvg(): string {
  const { size, color } = ICON

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" stroke="${color}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="6.5"/><path d="M8 4.5V8l2.5 1.5"/></svg>`
}

/**
 * How long until `resetsAt`, as `3h 12m` or `2d 4h`.
 */
function timeUntil(resetsAt: string | undefined, nowMs: number): string | null {
  const resetMs = resetsAt ? Date.parse(resetsAt) : NaN
  if (!Number.isFinite(resetMs)) return null

  const minutes = Math.max(0, Math.round((resetMs - nowMs) / MINUTE))
  const days = Math.floor(minutes / 1440)
  const hours = Math.floor((minutes % 1440) / 60)
  const mins = minutes % 60

  if (days > 0) return `${days}d ${hours}h`
  if (hours > 0) return `${hours}h ${mins}m`

  return `${mins}m`
}

/**
 * The plan windows the band shows: 5-hour and 7-day.
 */
function planWindows(rateLimits: SessionRateLimit[]): UsageWindow[] {
  return rateLimits
    .filter(limit => limit.kind in WINDOW_LABELS)
    .map(({ kind, percentUsed, resetsAt }) => ({ kind, percentUsed, resetsAt }))
}

/**
 * The plan windows saved by the last session that saw them, so a new chat
 * shows them before its first reply. A window whose reset has passed has
 * started over: it reads 0% with no countdown until a reply reports it.
 */
async function savedWindows($: EngineInterface, nowMs: number): Promise<UsageWindow[]> {
  const saved = await $.store.get(LAST_WINDOWS_KEY)
  if (!Array.isArray(saved)) return []

  return (saved as UsageWindow[])
    .filter(window => typeof window?.kind === 'string' && typeof window.percentUsed === 'number')
    .map(window => {
      const resetMs = window.resetsAt ? Date.parse(window.resetsAt) : NaN
      return Number.isFinite(resetMs) && resetMs <= nowMs ? { kind: window.kind, percentUsed: 0 } : window
    })
}

/**
 * How full the context is on its way to auto-compaction, or to the whole
 * window when auto-compaction is off. Before the first reply of a session (or
 * of a just-compacted context) the engine has no fill yet: that reads as 0%.
 * The summary breakdown is a local estimate and sends no request.
 */
async function contextFill($: EngineInterface): Promise<ContextFill | null> {
  const { context } = await $.session.usage({ breakdown: 'summary' })

  const threshold = context.breakdown?.isAutoCompactEnabled ? context.breakdown.autoCompactThreshold : undefined
  const limit = threshold ?? context.window
  if (!limit) return null

  return { percent: Math.round(((context.tokens ?? 0) / limit) * 100), isToCompaction: threshold !== undefined }
}

/**
 * Stores the latest figures and the time the reset countdowns count from.
 * Fresh plan windows are saved for the next session; with none reported yet,
 * the band keeps the ones it already shows.
 */
async function record($: EngineInterface, rateLimits: SessionRateLimit[]) {
  const fresh = planWindows(rateLimits)
  const context = await contextFill($)

  if (fresh.length > 0) {
    await $.store.set(LAST_WINDOWS_KEY, fresh).catch(() => undefined)
  }

  await update($, reading, previous => ({ windows: fresh.length > 0 ? fresh : (previous?.windows ?? []), context }))
  await tick($)
}

/**
 * Moves the reset countdowns on.
 */
async function tick($: EngineInterface) {
  const nowMs = await $.clock.now()
  await update($, now, () => nowMs)
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const result = await next(e)
    const nowMs = await $.clock.now()
    const restored = await savedWindows($, nowMs)
    await update($, reading, previous => ({ windows: previous?.windows.length ? previous.windows : restored, context: previous?.context ?? null }))
    await record($, (await $.session.usage()).rateLimits)
    $.clock.every(MINUTE, () => void tick($))

    return result
  })

  on('session.measure', async ($, e, next) => {
    await record($, e.rateLimits)

    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const current = await read($, reading)
    const hasFigures = current !== null && (current.windows.length > 0 || current.context !== null)

    if (e.props.hasSurvey || !hasFigures) {
      return next(e)
    }

    const nowMs = await read($, now)
    const table = $.ui.resolve(e)
    const meter: Meter = { table, Svg: e.surface !== 'terminal' && 'Svg' in table ? table.Svg : null }
    const { Box } = meter.table

    return (
      <Box flexDirection="row" flexWrap="wrap" columnGap={3} rowGap={0}>
        {current.windows.map(window => renderWindow(meter, window, nowMs))}
        {current.context && renderContext(meter, current.context)}
      </Box>
    )
  })
}

/**
 * A cell bar for the terminal, which draws no SVG.
 */
function renderCellBar({ table }: Meter, percent: number, color: string) {
  const { Box } = table
  const filled = Math.round(fillFraction(percent) * BAR_CELLS)

  return (
    <Box flexDirection="row" width={BAR_CELLS} height={1}>
      {filled > 0 && <Box width={filled} height={1} backgroundColor={color} />}
      {filled < BAR_CELLS && <Box width={BAR_CELLS - filled} height={1} backgroundColor="subtle" />}
    </Box>
  )
}

/**
 * A gauge drawn from SVG markup where the surface draws SVG, else a cell bar.
 */
function renderGauge(meter: Meter, svg: string, alt: string, size: { width: number; height: number }, percent: number) {
  const color = severityColor(percent)
  const { Svg } = meter

  return Svg ? <Svg source={svg} alt={alt} {...size} /> : renderCellBar(meter, percent, color)
}

/**
 * A label, its gauge, the coloured percentage and anything after them.
 */
function renderMeter(meter: Meter, label: string, gauge: RenderElement, percent: number, after: RenderElement[] = []) {
  const { Box, Text } = meter.table

  return (
    <Box flexDirection="row" alignItems="center" columnGap={1}>
      <Text dimColor>{label}</Text>
      {gauge}
      <Text color={severityColor(percent)}>{Math.round(percent)}%</Text>
      {after}
    </Box>
  )
}

/**
 * The time to a reset: a clock icon and the time, or words on the terminal.
 */
function renderReset({ table, Svg }: Meter, resetIn: string) {
  const { Box, Text } = table

  if (!Svg) {
    return <Text dimColor>resets in {resetIn}</Text>
  }

  return (
    <Box flexDirection="row" alignItems="center" columnGap="xs">
      <Svg source={clockSvg()} alt="resets in" width={ICON.size} height={ICON.size} />
      <Text dimColor>{resetIn}</Text>
    </Box>
  )
}

/**
 * One plan window as a bar, with the time to its reset.
 */
function renderWindow(meter: Meter, window: UsageWindow, nowMs: number) {
  const label = WINDOW_LABELS[window.kind] ?? window.kind
  const percent = window.percentUsed
  const resetIn = timeUntil(window.resetsAt, nowMs)
  const alt = `${label} ${Math.round(percent)}% used`
  const gauge = renderGauge(meter, barSvg(percent, severityColor(percent)), alt, BAR_PX, percent)

  return renderMeter(meter, label, gauge, percent, resetIn ? [renderReset(meter, resetIn)] : [])
}

/**
 * The context fill as a ring, measured to auto-compaction when that is on.
 */
function renderContext(meter: Meter, context: ContextFill) {
  const { percent, isToCompaction } = context
  const alt = `context ${percent}% full${isToCompaction ? ' toward auto-compaction' : ''}`
  const gauge = renderGauge(meter, ringSvg(percent, severityColor(percent)), alt, { width: RING.size, height: RING.size }, percent)

  return renderMeter(meter, 'ctx', gauge, percent)
}
