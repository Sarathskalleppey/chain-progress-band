# chain-progress-band

A Claude Code mod that draws one row above the message box: four equal rounded
cylinders showing a long test chain's progress and how much of each usage
window is left.

```
Chain ▰▰▰▰▰▰ done   5h ▰▰▰░░░ 41%   7d ▰░░░░░ 25%   ctx ▰▰▰░░░ 53%   43 not ok   resets 5h 1h3m · 7d 1d11h
```

Every pipe is the same size and a fuller pipe always means the better state:
a usage window drains as it is used, the chain fills as it runs.

- **Chain** — a test chain's progress, read from its own log files. Fills as the
  run goes on; the figure is the time still to go, or `done`. Green past 80%,
  yellow from 50 to 80, red below 50 — and red on any failure whatever the
  progress, so a bad run never reads green. The failure count follows the row.
- **5h / 7d** — the five-hour and weekly usage windows. Green under 50% used,
  yellow to 80, red past it, with the reset times at the end of the row.
- **ctx** — how much of the session's context window is left.

A toast is raised once each time a window first reaches yellow or red, not on
every measurement.

The row keeps to one line. Where the band is narrow the trailing text gives way
in stages — the reset times lose their labels, then go, then the failure count
goes — rather than wrapping. The pipes never shrink.

Drawn with `Svg` on the desktop, VS Code and mobile; on a terminal, which has no
`Svg`, the same pipes are drawn with round caps and cells.

## Install

```
/plugin install chain-progress-band --marketplace Sarathskalleppey/chain-progress-band
```

Answer `y` to add the marketplace, then choose a scope.

## The chain row is machine-specific

The usage pipes work anywhere. The chain pipe does not: the mod looks for a
chain's progress files under a hardcoded scratchpad root,

```
C:/Users/seufd/AppData/Local/Temp/claude
```

searching each `<project>/<session>/scratchpad/fast/progress.txt` and caching
the one it finds. On any other machine that path does not exist, the lookup
fails quietly, and the row simply draws the three usage pipes with no chain.

It also expects a particular log shape — `progress.txt` carrying the markers
`worker copy ready`, `backend done`, `screen tests done`, `installer built`,
`packaged tests done` and `FINISHED-FAST-CHAIN`, and per-worker files whose
lines read `<name>: exit <code>`. Point it at a different chain and the chain
pipe stays empty.

Making the root and the markers configurable is the obvious next step.

## Files

- `.claude-plugin/plugin.json` — the manifest
- `hooks/hooks.json` — names the hooks module
- `hooks/register.tsx` — the whole mod: reading the chain, reading usage,
  the toast, and the row
- `types/index.d.ts` — the `$.state` contract
