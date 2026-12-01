import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { ChainView, Level, UsageLimit, UsageView } from '../types'

const chain = atom({ plugin: 'chain-progress-band', key: 'chain' } as const, null)
const usage = atom({ plugin: 'chain-progress-band', key: 'usage' } as const, null)
const dir = atom({ plugin: 'chain-progress-band', key: 'dir' } as const, null)
const levels = atom({ plugin: 'chain-progress-band', key: 'levels' } as const, {})

// Where sessions keep their scratchpads; the chain (fast-chain.sh) writes its
// progress under <project>/<session>/scratchpad/fast. Read only, never written.
const ROOT = 'C:/Users/seufd/AppData/Local/Temp/claude'
const SKIP = 'C--Users-seufd-AppData-Local-Temp-claude-sandbox-status-'

// What a full chain came to last time, used for the "left" estimate.
const TOTAL_MIN = 82
const BACKEND = 115
const SCREENS = 128
const PACKED = 34

const ON = '\u2588'
const OFF = '\u2591'
// The round ends that make a pipe of the cells between them.
const CAP_LEFT = '\u25d6'
const CAP_RIGHT = '\u25d7'
// Every pipe is this many cells, whatever the band's width, so all four are
// the same size and the row never rescales them against each other.
const CELLS = 6

const clamp = (n: number, low: number, high: number) => (n < low ? low : n > high ? high : n)

// Every pipe is given the share to draw, not the share consumed, so a fuller
// pipe always means the better state: a window's fill is what is left in it,
// and the chain's is how far along the run is. This is the terminal's pipe,
// where the only shapes are the ones in the font.
const pipe = (fill: number, cells: number) => {
  const rounded = clamp(Math.round((fill / 100) * cells), 0, cells)
  // Any fill at all shows as at least one cell, so a pipe that has something
  // in it is never drawn as empty. The drawn cylinder does the same with its
  // two-pixel minimum.
  const on = fill > 0 ? Math.max(rounded, 1) : 0

  return { on: ON.repeat(on), off: OFF.repeat(cells - on) }
}

// The drawn pipe, for the surfaces that have Svg. CSS pixels, sized to sit on
// a text row.
const PIPE_W = 64
const PIPE_H = 11
// The chain gets half a pipe, so full it reaches only the halfway mark of a
// usage pipe and the two can never be read as the same measure.
const HALF_W = PIPE_W / 2
const HALF_CELLS = CELLS / 2

// An Svg is handed to the surface as markup and drawn as an image, so it
// cannot read the theme's colours the way a Text can: these are fixed, and
// chosen to hold up on a light or a dark background.
const HEX: Record<Level, string> = { ok: '#1D9E75', warn: '#BA7517', low: '#E24B4A' }

// One cylinder: a rounded track holding a rounded fill of the share given.
// The track's grey is an alpha so it shows on either background.
const cylinder = (fill: number, hex: string, width: number) => {
  const span = clamp(fill / 100, 0, 1) * (width - 2)
  const inner =
    span <= 0
      ? ''
      : `<rect x="1" y="1" width="${Math.max(Math.round(span * 10) / 10, 2)}" height="${
          PIPE_H - 2
        }" rx="${(PIPE_H - 2) / 2}" fill="${hex}"/>`

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${PIPE_H}" ` +
    `width="${width}" height="${PIPE_H}">` +
    `<rect x="0.5" y="0.5" width="${width - 1}" height="${PIPE_H - 1}" ` +
    `rx="${(PIPE_H - 1) / 2}" fill="rgba(128,128,128,0.22)" stroke="${hex}" ` +
    `stroke-opacity="0.5"/>${inner}</svg>`
  )
}

const lines = (text: string) => text.split('\n').filter(line => line.trim() !== '')

// A worker writes one line per test: "<name>: exit <code>", with " | <detail>"
// after it only when there is detail. The backend's lines end right after the
// code, so a rule that looks for "exit 0 " with a trailing space matches none
// of them and counts every passing backend test as a failure. Read the code
// instead. A line that is no result at all (the backend's "FAILURES: 0" spill)
// has no ": exit " and is left out of both the total and the failures.
const resultCode = (line: string): number | null => {
  const found = /: exit (\d+)(?:\s|$)/.exec(line)
  const code = found?.[1]

  return code === undefined ? null : Number(code)
}

const textAt = async ($: EngineInterface, path: string): Promise<string> => {
  try {
    return await $.fs.read(path)
  } catch {
    return ''
  }
}

// Keeps the folder it found; looks again only once that one is gone.
const findDir = async ($: EngineInterface, held: string | null): Promise<string | null> => {
  if (held !== null && (await $.fs.exists(`${held}/progress.txt`))) {
    return held
  }

  let projects: { name: string; kind: string }[] = []
  try {
    projects = await $.fs.list(ROOT)
  } catch {
    return null
  }

  let looks = 0
  for (const project of projects) {
    if (project.kind !== 'dir' || project.name.startsWith(SKIP)) {
      continue
    }

    let sessions: { name: string; kind: string }[] = []
    try {
      sessions = await $.fs.list(`${ROOT}/${project.name}`)
    } catch {
      continue
    }

    for (const session of sessions) {
      if (session.kind !== 'dir' || looks > 400) {
        continue
      }

      looks += 1
      const candidate = `${ROOT}/${project.name}/${session.name}/scratchpad/fast`
      if (await $.fs.exists(`${candidate}/progress.txt`)) {
        return candidate
      }
    }
  }

  return null
}

const snapshot = async ($: EngineInterface, at: string): Promise<ChainView | null> => {
  const progress = lines(await textAt($, `${at}/progress.txt`))

  // The newest run starts at the last "worker copy ready" line.
  let start = -1
  progress.forEach((line, index) => {
    if (line.includes('worker copy ready')) {
      start = index
    }
  })

  if (start < 0) {
    return null
  }

  const mine = progress.slice(start)
  const has = (marker: string) => mine.some(line => line.includes(marker))

  const codes = async (...names: string[]) => {
    const found: number[] = []
    for (const name of names) {
      for (const line of lines(await textAt($, `${at}/${name}`))) {
        if (line.includes('WORKER-DONE')) {
          continue
        }

        const code = resultCode(line)
        if (code !== null) {
          found.push(code)
        }
      }
    }

    return found
  }

  const count = async (...names: string[]) => (await codes(...names)).length

  const notOk = async (...names: string[]) =>
    (await codes(...names)).filter(code => code !== 0).length

  if (has('FINISHED-FAST-CHAIN')) {
    const last = mine.find(line => line.includes('packaged tests done')) ?? ''

    return {
      pct: 100,
      stage: 'finished',
      detail: last.replace(/^\d+ min: /, '').slice(0, 70),
      left: 'done',
      bad: await notOk('backend.1', 'backend.2', 'dev.1', 'dev.2', 'pkg.1', 'pkg.2'),
      done: true,
    }
  }

  let pct = 0
  let stage = 'tests (backend)'
  let detail = ''
  let bad = 0

  if (has('packaged tests done')) {
    pct = 100
    stage = 'wrapping up'
    bad = await notOk('pkg.1', 'pkg.2')
  } else if (has('installer built')) {
    stage = 'packaged-app tests'
    const done = await count('pkg.1', 'pkg.2')
    pct = 73 + 27 * Math.min(1, done / PACKED)
    detail = `${done}/${PACKED}`
    bad = await notOk('dev.1', 'dev.2')
  } else if (has('screen tests done')) {
    stage = 'building the installer'
    pct = 70
    bad = await notOk('dev.1', 'dev.2')
  } else if (has('backend done')) {
    stage = 'screen tests'
    const done = await count('dev.1', 'dev.2')
    pct = 5 + 62 * Math.min(1, done / SCREENS)
    detail = `${done}/${SCREENS}`
    bad = await notOk('dev.1', 'dev.2')
  } else {
    const done = await count('backend.1', 'backend.2')
    pct = 5 * Math.min(1, done / BACKEND)
    detail = `${done}/${BACKEND}`
  }

  const leftMin = Math.max(1, Math.round(TOTAL_MIN * (1 - pct / 100)))

  return {
    // A run that has started never reads 0%. The backend stage is only a
    // twentieth of the whole, so a few tests into it the true figure rounds
    // to nothing and the pipe looks dead rather than early. Round any real
    // progress up to 1 instead of rebalancing the stages, which are already
    // in proportion to how long each one actually takes.
    pct: pct > 0 ? Math.max(1, Math.round(pct)) : 0,
    stage,
    detail,
    left: `about ${leftMin} min left`,
    bad,
    done: false,
  }
}

const resetText = (iso: string | undefined, now: number) => {
  if (iso === undefined) {
    return ''
  }

  const ms = Date.parse(iso) - now
  if (Number.isNaN(ms)) {
    return ''
  }

  if (ms <= 0) {
    return 'resetting'
  }

  const mins = Math.round(ms / 60000)
  const days = Math.floor(mins / 1440)
  const hours = Math.floor((mins % 1440) / 60)
  const left = days > 0 ? `${days}d ${hours}h` : hours > 0 ? `${hours}h ${mins % 60}m` : `${mins}m`

  return `${left} left`
}

// The terse form for the end of the one line: "3h51m", "1d14h", "47m", or
// "now" for a window that is resetting. resetText's roomier wording is still
// what the toast says, where there is space for it.
const briefReset = (iso: string | undefined, now: number) => {
  if (iso === undefined) {
    return ''
  }

  const ms = Date.parse(iso) - now
  if (Number.isNaN(ms)) {
    return ''
  }

  if (ms <= 0) {
    return 'now'
  }

  const mins = Math.round(ms / 60000)
  const days = Math.floor(mins / 1440)
  const hours = Math.floor((mins % 1440) / 60)

  return days > 0 ? `${days}d${hours}h` : hours > 0 ? `${hours}h${mins % 60}m` : `${mins}m`
}

const limitName = (kind: string) =>
  kind === 'five_hour'
    ? 'Session'
    : kind === 'seven_day'
      ? 'Weekly'
      : kind === 'spend_limit'
        ? 'Spend'
        : kind

// A window's rule, and the toast's, read off how much is used: up to half is
// green, over half to four fifths yellow, past four fifths red.
const levelOf = (used: number): Level => (used > 80 ? 'low' : used > 50 ? 'warn' : 'ok')

// The chain's rule runs the other way, because progress is good where usage is
// not: past four fifths done is green, half to four fifths yellow, under half
// red. A finished run is 100 along, so it comes out green.
//
// Any failure takes it red whatever the progress, so the colour never says a
// run went well when it did not. Progress still shows in how full it is.
const chainLevel = (pct: number, bad: number): Level =>
  bad > 0 ? 'low' : pct > 80 ? 'ok' : pct >= 50 ? 'warn' : 'low'

const RANK: Record<Level, number> = { ok: 0, warn: 1, low: 2 }

const TONE: Record<Level, string> = { ok: 'success', warn: 'warning', low: 'error' }

const asLevel = (raw: Level | undefined): Level => raw ?? 'ok'

const leftOf = (percentUsed: number) => clamp(Math.round(100 - percentUsed), 0, 100)

// Everything that takes `$` is declared here, at the top of the file. The
// engine reads the module's source before it runs and only lets `$` be used as
// `$.noun.method(...)` or handed to a function declared at this level, so a
// helper nested inside `register` fails the load outright.
//
// Raise a toast only when a window first reaches a level, so a long session is
// told once per step down rather than at every measurement. A window that
// resets goes back to ok, so the next time it fills it is announced again.
const announce = async ($: EngineInterface, view: UsageView) => {
  const seen = await read($, levels)
  const now: Record<string, Level> = {}
  const news: string[] = []

  for (const limit of view.limits) {
    const level = levelOf(Math.round(limit.percentUsed))
    now[limit.kind] = level

    if (RANK[level] > RANK[asLevel(seen[limit.kind])]) {
      const resets = resetText(limit.resetsAt, view.now)
      const used = Math.round(limit.percentUsed)
      news.push(`${limitName(limit.kind)} at ${used}% used${resets === '' ? '' : ` (${resets})`}`)
    }
  }

  await update($, levels, () => now)

  if (news.length > 0) {
    $.ui.toast(`Usage: ${news.join(' · ')}`)
  }
}

const readUsage = async ($: EngineInterface) => {
  try {
    const now = await $.session.usage()
    const view: UsageView = {
      limits: now.rateLimits.map(limit => ({
        kind: limit.kind,
        percentUsed: limit.percentUsed,
        resetsAt: limit.resetsAt,
      })),
      contextPercent: now.context.percent ?? null,
      now: await $.clock.now(),
    }

    await update($, usage, () => view)
    await announce($, view)
  } catch {
    // No reading yet; the next measurement fills it in.
  }
}

const readChain = async ($: EngineInterface) => {
  try {
    const held = await read($, dir)
    const at = await findDir($, held)

    if (at === null) {
      await update($, chain, () => null)

      return
    }

    if (at !== held) {
      await update($, dir, () => at)
    }

    const view = await snapshot($, at)
    await update($, chain, () => view)
  } catch {
    // The bar stays as it was.
  }
}

export const register: Register = on => {
  let timer: { cancel: () => void } | null = null

  on('session.start', async ($, e, next) => {
    timer?.cancel()

    const tick = async () => {
      await readChain($)
    }

    await readUsage($)
    await tick()
    timer = $.clock.every(10000, () => {
      void tick()
    })

    return next(e)
  })

  // Usage is pushed, not polled: this fires after each turn, and whenever a
  // rate-limit window moves a whole point.
  on('session.measure', async ($, e, next) => {
    await readUsage($)

    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    // The band is also where the engine's own notices sit, `hasSurvey` true
    // while one holds it. The row is drawn anyway: a notice about the weekly
    // limit can hold the band for hours, and those are the hours when the
    // pipes are worth seeing. The two stack.
    const run = await read($, chain)
    const limits = await read($, usage)

    // Never yield silently. With nothing to show the row says so, so an empty
    // band always means the hook did not run, never that it ran and passed.
    if (run === null && limits === null) {
      const { Box, Text } = $.ui.resolve(e)

      return (
        <Box flexDirection="row">
          <Text dimColor>chain-progress-band: no figures yet</Text>
        </Box>
      )
    }

    // Four pipes of one size on one row. Each drains as its thing is used up,
    // and takes its colour from how much is used, by the single rule levelOf
    // holds. The chain's "used" is how far along the run is, so its pipe runs
    // down as the run goes on and the figure beside it is the time still to go.
    const parts: {
      key: string
      label: string
      fill: number
      figure: string
      level: Level
      wide: boolean
    }[] = []
    const resets: string[] = []

    if (run !== null) {
      parts.push({
        key: 'chain',
        label: 'Chain',
        fill: run.pct,
        figure: run.done ? 'done' : run.left.replace('about ', '').replace(' min left', 'm'),
        level: chainLevel(run.pct, run.bad),
        wide: false,
      })
    }

    if (limits !== null) {
      const named = (kind: string) => limits.limits.find((limit: UsageLimit) => limit.kind === kind)
      const wins: {
        key: string
        label: string
        used: number
        resetsAt?: string
      }[] = []
      const five = named('five_hour')
      const week = named('seven_day')
      const spend = named('spend_limit')

      if (five !== undefined) {
        wins.push({ key: 'five', label: '5h', used: five.percentUsed, resetsAt: five.resetsAt })
      }

      if (week !== undefined) {
        wins.push({ key: 'week', label: '7d', used: week.percentUsed, resetsAt: week.resetsAt })
      }

      if (spend !== undefined) {
        wins.push({
          key: 'spend',
          label: 'spend',
          used: spend.percentUsed,
          resetsAt: spend.resetsAt,
        })
      }

      // The context window has no reset: it is this session's own fill.
      if (limits.contextPercent !== null) {
        wins.push({ key: 'ctx', label: 'ctx', used: limits.contextPercent })
      }

      for (const win of wins) {
        parts.push({
          key: win.key,
          label: win.label,
          fill: leftOf(win.used),
          figure: `${leftOf(win.used)}%`,
          level: levelOf(Math.round(win.used)),
          wide: true,
        })

        const brief = briefReset(win.resetsAt, limits.now)
        if (brief !== '') {
          resets.push(`${win.label} ${brief}`)
        }
      }
    }

    // The other way to end up with nothing: figures that yield no pipe. Say
    // that too, rather than leave an empty band to be read as a dead mod.
    if (parts.length === 0) {
      const { Box, Text } = $.ui.resolve(e)

      return (
        <Box flexDirection="row">
          <Text dimColor>chain-progress-band: nothing to draw</Text>
        </Box>
      )
    }

    // The pipes keep their size whatever the room, so it is only the trailing
    // text that gives way to keep the band on one row: the reset times lose
    // their labels, then go, then the failure count goes.
    const room = parts.reduce(
      (n, part) => n + part.label.length + part.figure.length + (part.wide ? CELLS : HALF_CELLS) + 6,
      0,
    )
    const spare = (extra: number) => e.props.bodyColumns - room - extra

    let bad = run !== null && run.bad > 0 ? `  ${run.bad} not ok` : ''
    let when = resets.length === 0 ? '' : `  resets ${resets.join(' · ')}`

    if (when !== '' && spare(bad.length + when.length) < 0) {
      when = `  resets ${resets.map(entry => entry.split(' ')[1] ?? entry).join('/')}`
    }

    if (when !== '' && spare(bad.length + when.length) < 0) {
      when = ''
    }

    if (bad !== '' && spare(bad.length) < 0) {
      bad = ''
    }

    // The terminal has no Svg, so there the pipe is drawn out of round caps
    // and cells. Everywhere else it is a real cylinder.
    if (e.surface === 'terminal') {
      const { Box, Text } = $.ui.resolve(e)
      const drawn: JSX.Element[] = []

      parts.forEach((part, index) => {
        const tone = TONE[part.level]
        const body = pipe(part.fill, part.wide ? CELLS : HALF_CELLS)

        drawn.push(
          <Text key={`${part.key}-label`} weight="bold">
            {index === 0 ? '' : '  '}
            {part.label}{' '}
          </Text>,
          <Text key={`${part.key}-cap-left`} color={tone}>
            {CAP_LEFT}
          </Text>,
          <Text key={`${part.key}-on`} color={tone}>
            {body.on}
          </Text>,
          <Text key={`${part.key}-off`} dimColor>
            {body.off}
          </Text>,
          <Text key={`${part.key}-cap-right`} color={tone}>
            {CAP_RIGHT}
          </Text>,
          <Text key={`${part.key}-figure`} color={tone} weight="bold">
            {' '}
            {part.figure}
          </Text>,
        )
      })

      if (bad !== '') {
        drawn.push(
          <Text key="bad" color="error">
            {bad}
          </Text>,
        )
      }

      if (when !== '') {
        drawn.push(
          <Text key="resets" dimColor>
            {when}
          </Text>,
        )
      }

      return <Box flexDirection="row">{drawn}</Box>
    }

    const { Box, Text, Svg } = $.ui.resolve(e)
    const drawn: JSX.Element[] = []

    parts.forEach((part, index) => {
      drawn.push(
        <Text key={`${part.key}-label`} weight="bold">
          {index === 0 ? '' : '  '}
          {part.label}{' '}
        </Text>,
        <Svg
          key={`${part.key}-pipe`}
          alt={`${part.label}, ${part.figure} left`}
          width={part.wide ? PIPE_W : HALF_W}
          height={PIPE_H}
          source={cylinder(part.fill, HEX[part.level], part.wide ? PIPE_W : HALF_W)}
        />,
        <Text key={`${part.key}-figure`} color={TONE[part.level]} weight="bold">
          {' '}
          {part.figure}
        </Text>,
      )
    })

    if (bad !== '') {
      drawn.push(
        <Text key="bad" color="error">
          {bad}
        </Text>,
      )
    }

    if (when !== '') {
      drawn.push(
        <Text key="resets" dimColor>
          {when}
        </Text>,
      )
    }

    return <Box flexDirection="row">{drawn}</Box>
  })
}
