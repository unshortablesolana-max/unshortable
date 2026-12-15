// Live Jupiter market data: polled snapshot, rolling tick history, ticker strip and token market panel.
// Display only. Decisions always come from the analysis, never from these ticks.
import { useEffect, useRef, useState } from 'react'
import { api, type LiveSnapshot, type LiveWindow } from './api'
import { usd, price, qty } from './format'

type Tick = [number, number]
const MAX_TICKS = 240

// Polls /api/live while the tab is visible. Keeps a rolling price history per mint (token + hedges).
export function useLive(mint: string | null, enabled = true, everyMs = 8000) {
  const [snap, setSnap] = useState<LiveSnapshot | null>(null)
  const [error, setError] = useState(false)
  const hist = useRef(new Map<string, Tick[]>())
  const [, bump] = useState(0)
  useEffect(() => {
    if (!enabled) return
    let alive = true,
      timer: ReturnType<typeof setTimeout> | undefined
    const push = (m: string, t: number, v: number | null) => {
      if (v == null) return
      const a = hist.current.get(m) ?? []
      if (a.length && a[a.length - 1][1] === v && t - a[a.length - 1][0] < everyMs * 3) a[a.length - 1] = [t, v]
      else a.push([t, v])
      if (a.length > MAX_TICKS) a.splice(0, a.length - MAX_TICKS)
      hist.current.set(m, a)
    }
    async function tick() {
      if (document.visibilityState === 'visible') {
        try {
          const s = await api.live(mint)
          if (!alive) return
          if (mint) push(mint, s.at, s.price?.usdPrice ?? s.token?.usdPrice ?? null)
          for (const h of s.hedges) push(h.mint, s.at, h.usdPrice)
          setSnap(s)
          setError(false)
          bump((x) => x + 1)
        } catch {
          if (alive) setError(true)
        }
      }
      if (alive) timer = setTimeout(tick, everyMs)
    }
    setSnap((s) => (s && mint && s.token?.mint !== mint ? { ...s, token: null, price: null } : s))
    void tick()
    const onVis = () => {
      if (document.visibilityState === 'visible') {
        clearTimeout(timer)
        void tick()
      }
    }
    document.addEventListener('visibilitychange', onVis)
    return () => {
      alive = false
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVis)
    }
  }, [mint, enabled, everyMs])
  return { snap, error, history: (m: string) => hist.current.get(m) ?? [] }
}

function useAgo(at: number | undefined) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])
  if (!at) return '—'
  const s = Math.max(0, Math.round((now - at) / 1000))
  return s < 2 ? 'just now' : s < 60 ? `${s}s ago` : `${Math.round(s / 60)}m ago`
}

// Flashes a class when the value changes direction.
function useFlash(v: number | null | undefined) {
  const prev = useRef(v)
  const [cls, setCls] = useState('')
  useEffect(() => {
    if (v == null || prev.current == null || v === prev.current) {
      prev.current = v
      return
    }
    setCls(v > prev.current ? 'flash-up' : 'flash-down')
    prev.current = v
    const t = setTimeout(() => setCls(''), 900)
    return () => clearTimeout(t)
  }, [v])
  return cls
}

const chg = (p: number | null | undefined, d = 2) => (p == null ? '—' : `${p > 0 ? '+' : p < 0 ? '−' : ''}${Math.abs(p).toFixed(d)}%`)
const tone = (p: number | null | undefined) => (p == null || p === 0 ? '' : p > 0 ? 'up' : 'down')

function MiniLine({ ticks, w = 84, h = 26 }: { ticks: Tick[]; w?: number; h?: number }) {
  if (ticks.length < 2) return <svg width={w} height={h} className="mini" aria-hidden="true"><line x1={0} x2={w} y1={h / 2} y2={h / 2} className="mini-flat" /></svg>
  const vs = ticks.map((t) => t[1]),
    lo = Math.min(...vs),
    hi = Math.max(...vs),
    t0 = ticks[0][0],
    t1 = ticks[ticks.length - 1][0] || t0 + 1
  const pts = ticks.map(([t, v]) => `${(((t - t0) / (t1 - t0 || 1)) * (w - 2) + 1).toFixed(1)},${(h - 2 - ((v - lo) / (hi - lo || 1)) * (h - 4)).toFixed(1)}`).join(' ')
  const dir = vs[vs.length - 1] >= vs[0] ? 'up' : 'down'
  return (
    <svg width={w} height={h} className={'mini ' + dir} aria-hidden="true">
      <polyline points={pts} fill="none" strokeWidth={1.5} strokeLinejoin="round" />
    </svg>
  )
}

function TickerItem({ symbol, p, c, ticks, on, onClick }: { symbol: string; p: number | null; c: number | null; ticks: Tick[]; on: boolean; onClick?: () => void }) {
  const flash = useFlash(p)
  return (
    <button type="button" className={'tk ' + flash + (on ? ' on' : '')} onClick={onClick} aria-pressed={on} title={`Show live ${symbol} market`}>
      <div className="tk-top">
        <b>{symbol}</b>
        <span className={'chg ' + tone(c)}>{chg(c)}</span>
      </div>
      <div className="tk-bot">
        <span className="num">{price(p)}</span>
        <MiniLine ticks={ticks} />
      </div>
    </button>
  )
}

// Strip of the six hedge instruments, live from Jupiter Price v3.
export function LiveTicker({ live, active, onPick }: { live: ReturnType<typeof useLive>; active?: string | null; onPick?: (mint: string) => void }) {
  const ago = useAgo(live.snap?.at)
  if (!live.snap) return null
  return (
    <section className="ticker" aria-label="Live hedge instrument prices">
      <div className="tk-head">
        <span className={'live-dot' + (live.error ? ' off' : '')} /> Hedge instruments · Jupiter · <span className="num">{ago}</span>
      </div>
      <div className="tk-row">
        {live.snap.hedges.map((h) => (
          <TickerItem key={h.mint} symbol={h.symbol} p={h.usdPrice} c={h.change24h} ticks={live.history(h.mint)} on={active === h.mint} onClick={onPick && (() => onPick(h.mint))} />
        ))}
      </div>
    </section>
  )
}

// Live price chart from accumulated ticks: area, high/low guides and the latest point.
function TickChart({ ticks, width = 640, height = 200 }: { ticks: Tick[]; width?: number; height?: number }) {
  const m = { l: 8, r: 74, t: 14, b: 22 }
  if (ticks.length < 2)
    return (
      <div className="tick-wait" style={{ height }}>
        <span className="spin" /> Collecting live ticks… the chart builds up every few seconds.
      </div>
    )
  const vs = ticks.map((t) => t[1]),
    lo = Math.min(...vs),
    hi = Math.max(...vs),
    pad = (hi - lo || hi * 0.001 || 1) * 0.15,
    y0 = lo - pad,
    y1 = hi + pad,
    t0 = ticks[0][0],
    t1 = ticks[ticks.length - 1][0]
  const x = (t: number) => m.l + ((t - t0) / (t1 - t0 || 1)) * (width - m.l - m.r),
    y = (v: number) => m.t + (1 - (v - y0) / (y1 - y0)) * (height - m.t - m.b)
  const line = ticks.map(([t, v]) => `${x(t).toFixed(1)},${y(v).toFixed(1)}`).join(' L')
  const last = ticks[ticks.length - 1],
    dir = last[1] >= ticks[0][1] ? 'up' : 'down'
  const span = Math.round((t1 - t0) / 1000)
  return (
    <svg viewBox={`0 0 ${width} ${height}`} className={'chart live-chart ' + dir} role="img" aria-label={`Live price over the last ${span} seconds`}>
      <defs>
        <linearGradient id="lg-up" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor="var(--good)" stopOpacity="0.22" />
          <stop offset="1" stopColor="var(--good)" stopOpacity="0" />
        </linearGradient>
        <linearGradient id="lg-down" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor="var(--bad)" stopOpacity="0.2" />
          <stop offset="1" stopColor="var(--bad)" stopOpacity="0" />
        </linearGradient>
      </defs>
      {[hi, lo].map((v, i) => (
        <g key={i}>
          <line x1={m.l} x2={width - m.r} y1={y(v)} y2={y(v)} className="grid" strokeDasharray="3 4" />
          <text x={width - m.r + 6} y={y(v) + 4} className="tick">
            {i ? 'L ' : 'H '}
            {price(v)}
          </text>
        </g>
      ))}
      <path d={`M${line} L${x(t1)},${height - m.b} L${x(t0)},${height - m.b} Z`} fill={`url(#lg-${dir})`} />
      <path d={`M${line}`} fill="none" className="live-line" strokeWidth={2} strokeLinejoin="round" />
      <circle cx={x(last[0])} cy={y(last[1])} r={4} className="live-pt" />
      <circle cx={x(last[0])} cy={y(last[1])} r={4} className="live-pt pulse" />
      <text x={m.l} y={height - 4} className="tick">
        {span < 120 ? `${span}s` : `${Math.round(span / 60)} min`} of live ticks
      </text>
      <text x={width - m.r} y={height - 4} textAnchor="end" className="tick">
        now
      </text>
    </svg>
  )
}

// Price change for every window as diverging bars.
function ChangeBars({ stats }: { stats: Record<string, LiveWindow | null> }) {
  const rows = (['m5', 'h1', 'h6', 'h24'] as const).map((k) => ({ k, v: stats[k]?.priceChange ?? null }))
  const max = Math.max(1, ...rows.map((r) => Math.abs(r.v ?? 0)))
  return (
    <div className="cbars">
      {rows.map((r) => (
        <div className="cbar" key={r.k}>
          <span className="cbar-k">{LBL[r.k]}</span>
          <div className="cbar-track">
            <div className="cbar-mid" />
            {r.v != null && <div className={'cbar-fill ' + tone(r.v)} style={{ width: `${(Math.abs(r.v) / max) * 50}%`, [r.v >= 0 ? 'left' : 'right']: '50%' }} />}
          </div>
          <span className={'cbar-v chg ' + tone(r.v)}>{chg(r.v)}</span>
        </div>
      ))}
    </div>
  )
}

const LBL = { m5: '5m', h1: '1h', h6: '6h', h24: '24h' } as const
type Win = keyof typeof LBL

function Pressure({ w }: { w: LiveWindow | null }) {
  const b = w?.buyVolume ?? 0,
    s = w?.sellVolume ?? 0,
    tot = b + s
  if (!tot) return <div className="small">No trades in this window.</div>
  const bp = b / tot
  return (
    <div className="pressure">
      <div className="pr-bar" role="img" aria-label={`Buys ${Math.round(bp * 100)}% of volume`}>
        <div className="pr-buy" style={{ width: `${bp * 100}%` }} />
        <div className="pr-sell" style={{ width: `${(1 - bp) * 100}%` }} />
      </div>
      <div className="pr-legend">
        <span className="up">
          Buys {usd(b)} · {w?.numBuys ?? '—'} trades · {Math.round(bp * 100)}%
        </span>
        <span className="down">
          {Math.round((1 - bp) * 100)}% · {w?.numSells ?? '—'} trades · Sells {usd(s)}
        </span>
      </div>
    </div>
  )
}

// Live market panel for the selected token, from Jupiter Tokens v2 + Price v3.
export function LiveMarket({ live, mint, positionUsd, refPrice }: { live: ReturnType<typeof useLive>; mint: string; positionUsd?: number | null; refPrice?: number | null }) {
  const [win, setWin] = useState<Win>('h1')
  const ago = useAgo(live.snap?.at)
  const t = live.snap?.token?.mint === mint ? live.snap.token : null
  const p = t ? (live.snap?.price?.usdPrice ?? t.usdPrice) : null
  const flash = useFlash(p)
  if (!t)
    return (
      <div className="card section live-card">
        <h3>
          <span className={'live-dot' + (live.error ? ' off' : '')} /> Live market · Jupiter
        </h3>
        <div className="small">{live.error ? 'Live data unavailable right now. Retrying…' : 'Loading live market data…'}</div>
      </div>
    )
  const w = t.stats[win]
  const c24 = live.snap?.price?.change24h ?? t.stats.h24?.priceChange ?? null
  const ticks = live.history(mint)
  const drift = refPrice && p ? (p / refPrice - 1) * 100 : null
  const top = t.audit?.topHoldersPercentage
  return (
    <section className="card section live-card">
      <div className="lm-head">
        <div className="lm-id">
          {t.icon && <img src={t.icon} alt="" />}
          <div>
            <h3>
              <span className={'live-dot' + (live.error ? ' off' : '')} /> Live market · Jupiter · <span className="num">{ago}</span>
            </h3>
            <h2>
              {t.name} <span className="muted">{t.symbol}</span>
              {t.verified && <span className="badge b-strong lm-badge">Verified</span>}
              {t.organicScoreLabel && <span className={'badge lm-badge ' + (t.organicScoreLabel === 'high' ? 'b-strong' : t.organicScoreLabel === 'medium' ? 'b-partial' : 'b-none')} title="Jupiter organic score: how much activity looks like real traders">Organic {Math.round(t.organicScore ?? 0)}</span>}
            </h2>
          </div>
        </div>
        <div className="lm-price">
          <div className={'big num ' + flash}>{price(p)}</div>
          <div className={'chg ' + tone(c24)}>{chg(c24)} 24h</div>
          {drift != null && Math.abs(drift) >= 0.05 && (
            <div className="small">
              <span className={'chg ' + tone(drift)}>{chg(drift)}</span> since your analysis
              {positionUsd ? ` · position ≈ ${usd(positionUsd * (1 + drift / 100))}` : ''}
            </div>
          )}
        </div>
      </div>

      <div className="lm-grid">
        <div className="lm-chart">
          <TickChart ticks={ticks} width={700} />
        </div>
        <div className="lm-side">
          <div className="lbl-sm">Price change</div>
          <ChangeBars stats={t.stats} />
        </div>
      </div>

      <div className="stats lm-stats">
        <div className="stat"><div className="k">Market cap</div><div className="v">{usd(t.marketCapUsd)}</div><div className="d">FDV {usd(t.fdvUsd)}</div></div>
        <div className="stat"><div className="k">Liquidity</div><div className="v">{usd(t.liquidityUsd)}</div><div className="d">{w?.liquidityChange != null ? <span className={'chg ' + tone(w.liquidityChange)}>{chg(w.liquidityChange)} {LBL[win]}</span> : 'all Jupiter routes'}</div></div>
        <div className="stat"><div className="k">Holders</div><div className="v">{t.holderCount != null ? qty(t.holderCount) : '—'}</div><div className="d">{w?.holderChange != null ? <span className={'chg ' + tone(w.holderChange)}>{chg(w.holderChange, 3)} {LBL[win]}</span> : '—'}</div></div>
        <div className="stat"><div className="k">Top holders</div><div className="v">{top != null ? `${top.toFixed(1)}%` : '—'}</div><div className="d">{top == null ? 'of supply' : top > 50 ? 'concentrated supply' : 'of supply'}</div></div>
      </div>

      <div className="lm-flow">
        <div className="row lm-flow-head">
          <div className="lbl-sm">Order flow</div>
          <div className="seg">
            {(Object.keys(LBL) as Win[]).map((k) => (
              <button key={k} className={k === win ? 'on' : ''} onClick={() => setWin(k)}>
                {LBL[k]}
              </button>
            ))}
          </div>
        </div>
        <Pressure w={w} />
        <div className="lm-mini">
          <div><span className="k">Volume</span><b className="num">{usd((w?.buyVolume ?? 0) + (w?.sellVolume ?? 0))}</b>{w?.volumeChange != null && <span className={'chg ' + tone(w.volumeChange)}>{chg(w.volumeChange, 0)}</span>}</div>
          <div><span className="k">Traders</span><b className="num">{w?.numTraders ?? '—'}</b></div>
          <div><span className="k">Net buyers</span><b className={'num chg ' + tone(w?.numNetBuyers)}>{w?.numNetBuyers ?? '—'}</b></div>
          <div><span className="k">Organic buyers</span><b className="num">{w?.numOrganicBuyers ?? '—'}</b></div>
        </div>
      </div>

      {t.audit && (
        <div className="row lm-audit">
          <span className={'badge ' + (t.audit.mintAuthorityDisabled ? 'b-strong' : 'b-partial')}>Mint authority {t.audit.mintAuthorityDisabled ? 'off' : 'on'}</span>
          <span className={'badge ' + (t.audit.freezeAuthorityDisabled ? 'b-strong' : 'b-partial')}>Freeze authority {t.audit.freezeAuthorityDisabled ? 'off' : 'on'}</span>
          {t.tags.filter((x) => !['verified', 'strict', 'community'].includes(x)).slice(0, 4).map((x) => (
            <span key={x} className="badge b-none">{x.replace(/-/g, ' ')}</span>
          ))}
          <span className="small lm-note">Live display data. Your verdict uses the quotes and history fixed at analysis time.</span>
        </div>
      )}
    </section>
  )
}
