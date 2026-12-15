import type { Hedge, Option, Quote, DecayStatus } from './api'
import { usd, pct } from './format'

function ticks(min: number, max: number, n = 4) {
  const span = max - min || 1,
    raw = span / n,
    mag = 10 ** Math.floor(Math.log10(raw)),
    step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw
  const out: number[] = []
  for (let v = Math.ceil(min / step) * step; v <= max + 1e-12; v += step) out.push(Number(v.toFixed(12)))
  return out
}
const W = 640

// Nudge point labels apart vertically so they never overlap.
function placeLabels<T extends { cx: number; cy: number }>(pts: T[]): (T & { ly: number })[] {
  const out = pts.map((p) => ({ ...p, ly: p.cy - 10 })).sort((a, b) => a.ly - b.ly)
  for (let i = 1; i < out.length; i++) if (out[i].ly - out[i - 1].ly < 15) out[i].ly = out[i - 1].ly + 15
  return out
}

// Cost (x) vs remaining 95% risk (y) for every option. Bottom-left is better.
export function Frontier({ options, selected, onSelect }: { options: Option[]; selected?: string; onSelect?: (id: string) => void }) {
  const H = 300,
    m = { l: 64, r: 24, t: 20, b: 44 }
  const xmax = Math.max(1, ...options.map((o) => o.costUsd)) * 1.12,
    ymax = Math.max(1, ...options.map((o) => o.riskUsd)) * 1.12
  const x = (v: number) => m.l + (v / xmax) * (W - m.l - m.r),
    y = (v: number) => H - m.b - (v / ymax) * (H - m.t - m.b)
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="chart" role="img" aria-label="Cost versus remaining risk for each option">
      <rect x={m.l} y={m.t} width={(W - m.l - m.r) * 0.4} height={(H - m.t - m.b) * 0.4} transform={`translate(0 ${(H - m.t - m.b) * 0.6})`} fill="var(--good-soft)" />
      <text x={m.l + 8} y={H - m.b - 8} className="axis-note">
        cheaper and safer
      </text>
      {ticks(0, ymax).map((v) => (
        <g key={'y' + v}>
          <line x1={m.l} x2={W - m.r} y1={y(v)} y2={y(v)} className="grid" />
          <text x={m.l - 8} y={y(v) + 4} textAnchor="end" className="tick">
            {usd(v)}
          </text>
        </g>
      ))}
      {ticks(0, xmax).map((v) => (
        <text key={'x' + v} x={x(v)} y={H - m.b + 18} textAnchor="middle" className="tick">
          {usd(v)}
        </text>
      ))}
      <text x={(W + m.l) / 2} y={H - 6} textAnchor="middle" className="axis-label">
        Expected cost
      </text>
      <text x={14} y={(H - m.b + m.t) / 2} textAnchor="middle" className="axis-label ytitle" transform={`rotate(-90 14 ${(H - m.b + m.t) / 2})`}>
        Risk left (95%)
      </text>
      {placeLabels(options.map((o) => ({ o, cx: x(o.costUsd), cy: y(o.riskUsd) }))).map(({ o, cx, cy, ly }) => {
        const active = selected === o.id
        const anchor = cx > W * 0.62 ? 'end' : 'start'
        return (
          <g key={o.id} className="pt" onClick={() => onSelect?.(o.id)} style={{ cursor: onSelect ? 'pointer' : undefined }}>
            <circle
              cx={cx}
              cy={cy}
              r={active ? 9 : 7}
              fill={o.recommended ? 'var(--accent)' : o.state === 'verified' ? 'var(--ink)' : 'var(--card)'}
              stroke={o.recommended ? 'var(--card)' : o.state === 'rejected' ? '#b9b5aa' : 'var(--ink)'}
              strokeWidth={o.state === 'verified' || o.recommended ? 2 : 2.5}
              strokeDasharray={o.state === 'rejected' ? '3 2' : undefined}
            />
            {o.recommended && <circle cx={cx} cy={cy} r={14} fill="none" stroke="var(--accent)" strokeWidth={1.5} />}
            {Math.abs(ly - (cy - 10)) > 2 && <line x1={cx} y1={cy} x2={cx + (anchor === 'start' ? 12 : -12)} y2={ly - 4} className="grid" />}
            <text x={cx + (anchor === 'start' ? 14 : -14)} y={ly} textAnchor={anchor} className={'pt-label' + (o.recommended ? ' best' : o.state === 'rejected' ? ' dim' : '')}>
              {o.label}
            </text>
          </g>
        )
      })}
    </svg>
  )
}

// Daily returns of the hedge (x) vs the token (y), with the fitted hedge ratio.
export function Scatter({ hedge, token }: { hedge: Hedge; token: string }) {
  const H = 300,
    m = { l: 52, r: 16, t: 16, b: 44 }
  const pts = hedge.scatter
  const lim = (vals: number[]) => {
    const s = [...vals].map(Math.abs).sort((a, b) => a - b)
    return Math.max(0.02, s[Math.floor(s.length * 0.98)] ?? 0.05) * 1.1
  }
  const xl = lim(pts.map((p) => p[1])),
    yl = lim(pts.map((p) => p[2]))
  const x = (v: number) => m.l + ((Math.max(-xl, Math.min(xl, v)) + xl) / (2 * xl)) * (W - m.l - m.r)
  const y = (v: number) => H - m.b - ((Math.max(-yl, Math.min(yl, v)) + yl) / (2 * yl)) * (H - m.t - m.b)
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="chart" role="img" aria-label={`${token} daily moves against ${hedge.symbol}`}>
      <line x1={x(0)} x2={x(0)} y1={m.t} y2={H - m.b} className="axis0" />
      <line x1={m.l} x2={W - m.r} y1={y(0)} y2={y(0)} className="axis0" />
      {ticks(-yl, yl, 4).map((v) => (
        <text key={'y' + v} x={m.l - 6} y={y(v) + 4} textAnchor="end" className="tick">
          {pct(v, 0)}
        </text>
      ))}
      {ticks(-xl, xl, 4).map((v) => (
        <text key={'x' + v} x={x(v)} y={H - m.b + 16} textAnchor="middle" className="tick">
          {pct(v, 0)}
        </text>
      ))}
      {pts.map((p) => (
        <circle key={p[0]} cx={x(p[1])} cy={y(p[2])} r={3} className="dot" />
      ))}
      <line x1={x(-xl)} y1={y(-xl * hedge.beta)} x2={x(xl)} y2={y(xl * hedge.beta)} stroke="var(--accent)" strokeWidth={2.5} />
      <text x={(W + m.l) / 2} y={H - 6} textAnchor="middle" className="axis-label">
        {hedge.symbol} daily move
      </text>
      <text x={14} y={(H - m.b + m.t) / 2} textAnchor="middle" className="axis-label ytitle" transform={`rotate(-90 14 ${(H - m.b + m.t) / 2})`}>
        {token} daily move
      </text>
    </svg>
  )
}

// What selling 10/25/50/100% of the position costs, from live Jupiter quotes.
export function ExitCurve({ curve, width = W }: { curve: (Quote & { fraction: number })[]; width?: number }) {
  const W = width,
    H = 260,
    m = { l: 52, r: 24, t: 24, b: 44 }
  const ok = curve.filter((c) => c.costPct != null) as (Quote & { fraction: number; costPct: number })[]
  if (!ok.length) return <p className="muted">No live quotes available for this token.</p>
  const ymax = Math.max(.001, ...ok.map(c=>c.costPct)) * 1.25
  const ymin = Math.min(0, ...ok.map(c=>c.costPct)) * 1.15
  const x = (v: number) => m.l + v * (W - m.l - m.r),
    y = (v: number) => H - m.b - ((v-ymin) / (ymax-ymin)) * (H - m.t - m.b)
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="chart" role="img" aria-label="Exit cost by share of position sold">
      {ticks(ymin, ymax).map((v) => (
        <g key={v}>
          <line x1={m.l} x2={W - m.r} y1={y(v)} y2={y(v)} className="grid" />
          <text x={m.l - 6} y={y(v) + 4} textAnchor="end" className="tick">
            {pct(v, 2)}
          </text>
        </g>
      ))}
      {ok.length===curve.length && <polyline points={[[0, 0], ...ok.map((c) => [c.fraction, c.costPct])].map(([a, b]) => `${x(a)},${y(b)}`).join(' ')} fill="none" stroke="var(--ink)" strokeWidth={2.5} />}
      {ok.map((c) => (
        <g key={c.fraction}>
          <circle cx={x(c.fraction)} cy={y(c.costPct)} r={5} fill={c.fraction === 1 ? 'var(--accent)' : 'var(--ink)'} />
          <text x={x(c.fraction)} y={y(c.costPct) - 12} textAnchor={c.fraction === 1 ? 'end' : 'middle'} className="pt-label">
            {pct(c.costPct)} · {usd(c.costUsd)}
          </text>
          <text x={x(c.fraction)} y={H - m.b + 16} textAnchor={c.fraction === 1 ? 'end' : 'middle'} className="tick">
            sell {pct(c.fraction, 0)}
          </text>
        </g>
      ))}
      <text x={(W + m.l) / 2} y={H - 6} textAnchor="middle" className="axis-label">
        Share sold · negative cost means above market
      </text>
    </svg>
  )
}

export function Spark({ values, w = 120, h = 32, ref0 }: { values: number[]; w?: number; h?: number; ref0?: number }) {
  if (values.length < 2) return null
  const lo = Math.min(...values, ref0 ?? Infinity),
    hi = Math.max(...values, ref0 ?? -Infinity),
    span = hi - lo || 1
  const pt = (v: number, i: number) => `${(i / (values.length - 1)) * w},${h - 2 - ((v - lo) / span) * (h - 4)}`
  return (
    <svg viewBox={`0 0 ${w} ${h}`} width={w} height={h} className="spark" aria-hidden>
      {ref0 != null && <line x1={0} x2={w} y1={h - 2 - ((ref0 - lo) / span) * (h - 4)} y2={h - 2 - ((ref0 - lo) / span) * (h - 4)} className="grid" />}
      <polyline points={values.map(pt).join(' ')} fill="none" stroke="currentColor" strokeWidth={1.5} />
    </svg>
  )
}

const fmtDate = (t: number) => new Date(t * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })
const STATUS_FILL: Record<DecayStatus, string> = { stable: '#cfe9da', weakening: '#f6d58a', broken: '#e5484d', unknown: '#e7e4dc' }

// Rolling 30-day effectiveness of the walk-forward hedge, with the user's minimum, the breakdown line, and the
// monitor's status on each held-out day (what it would have said that day, with no look-ahead).
export function DecayChart({ rolling, min, timeline = [], width = W }: { rolling: { t: number; eff: number | null }[]; min: number; timeline?: { t: number; status: DecayStatus }[]; width?: number }) {
  const Wd = width,
    H = 248,
    m = { l: 46, r: 16, t: 16, b: 60 }
  const pts0 = rolling.filter((r) => r.eff != null) as { t: number; eff: number }[]
  if (pts0.length < 3) return <p className="muted">Not enough history for a rolling view.</p>
  const lo = Math.max(-1, Math.min(-0.2, ...pts0.map((r) => r.eff))),
    hi = 1
  const t0 = pts0[0].t,
    t1 = pts0[pts0.length - 1].t
  const x = (t: number) => m.l + ((t - t0) / (t1 - t0 || 1)) * (Wd - m.l - m.r),
    y = (v: number) => H - m.b - ((Math.max(lo, v) - lo) / (hi - lo)) * (H - m.t - m.b)
  const pts = pts0.map((r) => `${x(r.t)},${y(r.eff)}`).join(' ')
  const tl = timeline.filter((d) => d.t >= t0 && d.t <= t1)
  const cell = tl.length > 1 ? Math.max(1, (Wd - m.l - m.r) / ((t1 - t0) / 86400 + 1)) : 0
  return (
    <svg viewBox={`0 0 ${Wd} ${H}`} className="chart" role="img" aria-label="Rolling 30-day hedge effectiveness and daily monitor status">
      <rect x={m.l} y={y(0.1)} width={Wd - m.l - m.r} height={y(lo) - y(0.1)} fill="#fdecea" />
      {[0, 0.25, 0.5, 0.75, 1].filter((v) => v >= lo).map((v) => (
        <g key={v}>
          <line x1={m.l} x2={Wd - m.r} y1={y(v)} y2={y(v)} className="grid" />
          <text x={m.l - 6} y={y(v) + 4} textAnchor="end" className="tick">
            {Math.round(v * 100)}%
          </text>
        </g>
      ))}
      <line x1={m.l} x2={Wd - m.r} y1={y(min)} y2={y(min)} stroke="var(--warn)" strokeDasharray="5 4" />
      <text x={Wd - m.r} y={y(min) - 6} textAnchor="end" className="axis-note" style={{ fill: 'var(--warn)' }}>
        your minimum {Math.round(min * 100)}%
      </text>
      <text x={m.l + 6} y={y(lo) - 6} className="axis-note" style={{ fill: 'var(--bad)' }}>
        below 10%: hedge has stopped working
      </text>
      <polyline points={pts} fill="none" stroke="var(--ink)" strokeWidth={2.5} />
      <circle cx={x(t1)} cy={y(pts0[pts0.length - 1].eff)} r={5} fill="var(--accent)" />
      {tl.length > 0 && (
        <g>
          {tl.map((d) => (
            <rect key={d.t} x={x(d.t) - cell / 2} y={H - m.b + 12} width={cell + 0.5} height={10} fill={STATUS_FILL[d.status]} />
          ))}
          <text x={x(tl[0].t) - cell / 2 - 6} y={H - m.b + 21} textAnchor="end" className="tick">
            monitor
          </text>
        </g>
      )}
      <text x={m.l} y={H - 8} className="tick">
        {fmtDate(t0)}
      </text>
      <text x={Wd - m.r} y={H - 8} textAnchor="end" className="tick">
        {fmtDate(t1)}
      </text>
    </svg>
  )
}

// Net result in dollars over the days of one window, for several strategies (or a paper session vs holding).
export function NetChart({ series, width = W, height = 240, days }: { series: { label: string; values: number[]; color: string; dash?: boolean; bold?: boolean }[]; width?: number; height?: number; days?: number }) {
  const Wd = width,
    H = height,
    m = { l: 64, r: 190, t: 16, b: 32 }
  const all = series.flatMap((s) => s.values)
  if (!all.length) return null
  const n = Math.max(2, days ?? Math.max(...series.map((s) => s.values.length)))
  let lo = Math.min(0, ...all),
    hi = Math.max(0, ...all)
  const pad = (hi - lo || 1) * 0.08
  lo -= pad
  hi += pad
  const x = (i: number) => m.l + (i / (n - 1)) * (Wd - m.l - m.r),
    y = (v: number) => H - m.b - ((v - lo) / (hi - lo)) * (H - m.t - m.b)
  const ends = series
    .map((s) => ({ s, i: s.values.length - 1, v: s.values[s.values.length - 1] }))
    .sort((a, b) => y(a.v) - y(b.v))
  let last = -Infinity
  for (const e of ends) {
    const ly = Math.max(y(e.v) + 4, last + 14)
    ;(e as typeof e & { ly: number }).ly = ly
    last = ly
  }
  return (
    <svg viewBox={`0 0 ${Wd} ${H}`} className="chart" role="img" aria-label="Net result by day">
      {ticks(lo, hi).map((v) => (
        <g key={v}>
          <line x1={m.l} x2={Wd - m.r} y1={y(v)} y2={y(v)} className={v === 0 ? 'zero' : 'grid'} />
          <text x={m.l - 6} y={y(v) + 4} textAnchor="end" className="tick">
            {usd(v)}
          </text>
        </g>
      ))}
      {series.map((s) => (
        <polyline key={s.label} points={s.values.map((v, i) => `${x(i)},${y(v)}`).join(' ')} fill="none" stroke={s.color} strokeWidth={s.bold ? 3 : 2} strokeDasharray={s.dash ? '5 4' : undefined} />
      ))}
      {ends.map((e) => (
        <text key={e.s.label} x={x(e.i) + 8} y={(e as typeof e & { ly: number }).ly} className="pt-label" style={{ fill: e.s.color }}>
          {e.s.label} {usd(e.v)}
        </text>
      ))}
      <text x={m.l} y={H - 8} className="tick">
        day 0
      </text>
      <text x={x(n - 1)} y={H - 8} textAnchor="end" className="tick">
        day {n - 1}
      </text>
    </svg>
  )
}
