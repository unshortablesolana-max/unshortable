import { useId, createContext, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { api, ApiError, type Analysis, type Holding, type Option, type SearchResult, type ReplayStat, type Settlement, type SessionCheck, type Parsed, type Verification } from './api'
import { Frontier, Scatter, ExitCurve, Spark, DecayChart, NetChart } from './charts'
import { usd, pct, price, qty, short, date, num } from './format'
import { EXAMPLES, COINGECKO_API_URL } from './config'
import { useLive, LiveTicker, LiveMarket } from './live'
import { solanaWallets, onWalletsChanged, connect, disconnect, signTransaction, fromBase64, toBase64, walletError, onAccountChange, type Wallet, type WalletAccount } from './wallet'

const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/
type Conn = { wallet: Wallet; account: WalletAccount } | null

function Attribution() {
  return (
    <a className="attrib" href={COINGECKO_API_URL} target="_blank" rel="noreferrer">
      Data by CoinGecko API ↗
    </a>
  )
}

// ---------- wallet ----------
function WalletButton({ conn, setConn }: { conn: Conn; setConn: (c: Conn) => void }) {
  const [open, setOpen] = useState(false)
  const zone=useRef<HTMLDivElement>(null)
  useEffect(()=>{
    if(!open) return
    const away=(e:PointerEvent)=>{if (!zone.current?.contains(e.target as Node)) setOpen(false)}
    const escape=(e:KeyboardEvent)=>{if(e.key==='Escape'){setOpen(false);zone.current?.querySelector('button')?.focus()}}
    document.addEventListener('pointerdown',away)
    document.addEventListener('keydown',escape)
    return ()=>{document.removeEventListener('pointerdown',away);document.removeEventListener('keydown',escape)}
  },[open])
  const [wallets, setWallets] = useState(solanaWallets())
  const [err, setErr] = useState('')
  useEffect(() => onWalletsChanged(() => setWallets(solanaWallets())), [])
  if (conn)
    return (
      <div className="wallet">
        <span className="pill">
          <span className="dotg" />
          {short(conn.account.address)}
        </span>
        <button
          className="btn ghost sm"
          onClick={async () => {
            await disconnect(conn.wallet)
            setConn(null)
          }}
        >
          Disconnect
        </button>
      </div>
    )
  return (
    <div ref={zone} className="connect" style={{ position: 'relative' }}>
      <button className="btn" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        Connect wallet
      </button>
      {open && (
        <div className="menu" role="group" aria-label="Available wallets">
          {wallets.length === 0 && <p className="small" style={{ padding: 10, margin: 0 }}>No Solana wallet found in this browser. Install Phantom, Solflare or Backpack, then reload.</p>}
          {wallets.map((w) => (
            <button
              key={w.name}
              onClick={async () => {
                setErr('')
                try {
                  const account = await connect(w)
                  setConn({ wallet: w, account })
                  setOpen(false)
                } catch (e) {
                  setErr(walletError(e))
                }
              }}
            >
              <img src={w.icon} alt="" />
              {w.name}
            </button>
          ))}
          {err && <p className="small" style={{ color: 'var(--bad)', padding: '4px 10px', margin: 0 }}>{err}</p>}
        </div>
      )}
    </div>
  )
}

// ---------- input ----------
type Ask = {
  mint: string
  label: string
  amount: string
  mode: 'usd' | 'tokens'
  horizonDays: number
  lookbackDays: number
  participation: number
  feeBps: number
  carryPctYear: string
  maxExitSlippagePct: string
  maxCollateralUsd: string
  minEffectivenessPct: string
  maxTotalCostUsd: string
  maxLeverage: string
  allowSelling: boolean
  allowHedging: boolean
  mandateText: string
  mandateConfirmed: boolean
  mandateParsed: boolean
  mandateBlocking: number
}
const DEFAULT: Ask = { mint: '', label: '', amount: '50000', mode: 'usd', horizonDays: 30, lookbackDays: 180, participation: 0.1, feeBps: 6, carryPctYear: '', maxExitSlippagePct: '10', maxCollateralUsd: '', minEffectivenessPct: '25', maxTotalCostUsd: '', maxLeverage: '10', allowSelling: true, allowHedging: true, mandateText: '', mandateConfirmed: false, mandateParsed: false, mandateBlocking: 0 }
const numIn = (v: string) => v.replace(/[^0-9.]/g, '')

function Seg<T extends string | number>({ value, options, onChange, fmt }: { value: T; options: T[]; onChange: (v: T) => void; fmt?: (v: T) => string }) {
  return (
    <div className="seg">
      {options.map((o) => (
        <button key={String(o)} aria-pressed={o===value} className={o === value ? 'on' : ''} onClick={() => onChange(o)} type="button">
          {fmt ? fmt(o) : String(o)}
        </button>
      ))}
    </div>
  )
}

// Plain-English mandate: fixed rules on the server read it into the fields below, showing which words set each one.
// Nothing is guessed. Conflicts and unread instructions are listed, and a sale can only be approved once the user
// confirms the fields match what they wrote (the server re-checks the text against the values actually used).
function MandateText({ ask, setAsk }: { ask: Ask; setAsk: (a: Ask) => void }) {
  const [out, setOut] = useState<Parsed | null>(null)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const currentAsk=useRef(ask)
  useEffect(()=>{currentAsk.current=ask},[ask])
  async function read() {
    setBusy(true)
    setErr('')
    try {
      const r = await api.parse(ask.mandateText)
      if(currentAsk.current!==ask){ setErr('Your inputs changed. Read the updated mandate again.'); return }
      setOut(r)
      const f = r.fields
      setAsk({
        ...ask,
        mandateConfirmed: false,
        mandateParsed: true,
        mandateBlocking: r.conflicts.length + r.critical.length,
        ...(r.token ? { mint: r.token.mint, label: r.token.symbol } : {}),
        ...(f.usd != null ? { amount: String(f.usd), mode: 'usd' as const } : f.amount != null ? { amount: f.amount, mode: 'tokens' as const } : {}),
        ...(f.horizonDays != null ? { horizonDays: f.horizonDays } : {}),
        ...(f.maxExitSlippagePct != null ? { maxExitSlippagePct: String(f.maxExitSlippagePct) } : {}),
        ...(f.maxCollateralUsd != null ? { maxCollateralUsd: String(f.maxCollateralUsd) } : {}),
        ...(f.minEffectivenessPct != null ? { minEffectivenessPct: String(f.minEffectivenessPct) } : {}),
        ...(f.carryPctYear != null ? { carryPctYear: String(f.carryPctYear) } : {}),
        ...(f.maxTotalCostUsd != null ? { maxTotalCostUsd: String(f.maxTotalCostUsd) } : {}),
        ...(f.maxLeverage != null ? { maxLeverage: String(f.maxLeverage) } : {}),
        ...(f.allowSelling != null ? { allowSelling: f.allowSelling } : {}),
        ...(f.allowHedging != null ? { allowHedging: f.allowHedging } : {}),
      })
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'Could not read that')
    } finally {
      setBusy(false)
    }
  }
  const LABEL: Record<string, string> = { usd: 'Position', amount: 'Position', token: 'Token', horizonDays: 'Protect for', maxExitSlippagePct: 'Max exit cost', maxCollateralUsd: 'Max collateral', minEffectivenessPct: 'Min variance removed', carryPctYear: 'Carry', maxTotalCostUsd: 'Max total cost', maxLeverage: 'Max leverage', allowSelling: 'Selling', allowHedging: 'Hedging', position: 'Position' }
  const show = (k: string, v: unknown) =>
    k === 'usd' || k === 'maxCollateralUsd' || k === 'maxTotalCostUsd'
      ? usd(Number(v))
      : k === 'horizonDays'
        ? `${v} days`
        : k === 'amount'
          ? `${qty(Number(v))} tokens`
          : k === 'token'
            ? String(v)
            : k === 'carryPctYear'
              ? `${v}%/yr`
              : k === 'maxLeverage'
                ? `${v}x`
                : typeof v === 'boolean'
                  ? v
                    ? 'allowed'
                    : 'not allowed'
                  : `${v}%`
  return (
    <div className="nl">
      <label className="f" htmlFor="nl">
        Describe your mandate <span className="muted">(optional)</span>
      </label>
      <div className="nl-row">
        <textarea
          id="nl"
          className="input"
          rows={2}
          maxLength={600}
          placeholder="Protect $100k of POPCAT for 30 days. Never pay more than 5% to exit, max $20k collateral, hedge must cut swings by at least 30%."
          value={ask.mandateText}
          onChange={(e) => {
            setOut(null)
            setAsk({ ...ask, mandateText: e.target.value, mandateConfirmed: false, mandateParsed: false, mandateBlocking: 0 })
          }}
        />
        <div className="nl-btns">
          <button type="button" className="btn ghost" disabled={busy || ask.mandateText.trim().length < 3} onClick={read}>
            {busy ? 'Reading…' : 'Fill the form'}
          </button>
          {ask.mandateText && (
            <button
              type="button"
              className="linkbtn small"
              onClick={() => {
                setOut(null)
                setAsk({ ...ask, mandateText: '', mandateConfirmed: false, mandateParsed: false, mandateBlocking: 0 })
              }}
            >
              Clear text
            </button>
          )}
        </div>
      </div>
      {err && <p className="small" style={{ color: 'var(--bad)' }}>{err}</p>}
      {!out && !ask.mandateText && (
        <p className="small">
          Understands: position and token, protection period, max exit cost, max collateral, max leverage, max total cost, min variance removed (or swing cut), hedge carry, "do not sell", "do not hedge". Anything else, such as a stop-loss or take-profit, is flagged and blocks a sale until you remove it.
        </p>
      )}
      {out && (
        <div className="parsed">
          {out.understood.map((u) => (
            <span key={u.field} className="chip on" title={`from "${u.words}"`}>
              {LABEL[u.field] ?? u.field}: {u.field === 'token' && out.token ? `${out.token.symbol} (${short(out.token.mint)})` : show(u.field, u.value)}
            </span>
          ))}
          {out.conflicts.map((c) => (
            <span key={c.field} className="chip miss">
              Conflict: {LABEL[c.field] ?? c.field} is {c.values.map((v) => show(c.field, v)).join(' and ')}
            </span>
          ))}
          {out.unknown.map((u) => (
            <span key={u} className={'chip ' + (out.critical.includes(u) ? 'miss' : 'soft')} title="Not understood">
              Not read: “{u}”
            </span>
          ))}
        </div>
      )}
    </div>
  )
}

function AskCard({ ask, setAsk, holdings, onRun, busy }: { ask: Ask; setAsk: (a: Ask) => void; holdings: Holding[] | null; onRun: () => void; busy: boolean }) {
  const [query, setText] = useState('')
  const text = ask.mint ? (ask.label || ask.mint) : query
  const [results, setResults] = useState<SearchResult[]>([])
  const [open, setOpen] = useState(false)
  const [cursor,setCursor]=useState(-1)
  const [searchNote,note]=useState('')
  const [limits,setLimits]=useState(!!ask.mandateText)
  const [written,setWritten]=useState(!!ask.mandateText)
  useEffect(() => {
    const q=text.trim()
    setCursor(-1)
    setResults([])
    if (!open || q.length < 2 || MINT_RE.test(q) || q === ask.label) {note('');return}
    let active=true
    note('Looking up tokens…')
    const timer=window.setTimeout(async()=>{
      try{
        const r=await api.search(q)
        if(active){setResults(r.results);note(r.results.length?'':'No match. Try another symbol or paste the full mint.')}
      }catch{if(active)note('Search unavailable. Paste a Solana mint or try an example.')}
    },300)
    return ()=>{active=false;window.clearTimeout(timer)}
  }, [text,ask.label,open])
  const pick = (mint: string, label: string, amount?: string) => {
    setAsk({ ...ask, mint, label, ...(amount ? { amount, mode: 'tokens' as const } : {}) })
    setOpen(false)
  }
  const validAmount=Number.isFinite(Number(ask.amount)) && Number(ask.amount)>0
  const ready = MINT_RE.test(ask.mint) && validAmount
  return (
    <section className="card setup" id="position">
      <div className="positionHead">
        <h2>Your position</h2>
        <button type="button" className="describe" aria-expanded={written} aria-controls="written" onClick={()=>{
          setWritten(!written)
          if(!written){setLimits(true);requestAnimationFrame(()=>document.getElementById('nl')?.focus())}
        }}>{written?'Hide instructions':ask.mandateText?'Edit instructions':'Describe in plain English'} <span aria-hidden="true">{written?'−':'+'}</span></button>
      </div>
      <div hidden={!written} id="written"><MandateText ask={ask} setAsk={setAsk} /></div>
      <form
        className="ask"
        onSubmit={(e) => {
          e.preventDefault()
          if (ready && !busy) onRun()
        }}
      >
        <div className="field">
          <label className="f" htmlFor="tok">
            Solana token
          </label>
          <input
            id="tok"
            className="input"
            placeholder="Search token or paste mint"
            role="combobox" aria-autocomplete="list" aria-expanded={open && !!results.length}
            aria-controls="matches" aria-activedescendant={open && cursor>=0?'match-'+cursor:undefined}
            onKeyDown={e=>{
              if(e.key==='Escape'){setOpen(false);return}
              if(!open||!results.length)return
              if(e.key==='ArrowDown'||e.key==='ArrowUp'){
                e.preventDefault()
                const i=e.key==='ArrowDown'?(cursor+1)%results.length:cursor<=0?results.length-1:cursor-1
                setCursor(i);document.getElementById('match-'+i)?.scrollIntoView({block:'nearest'})
              }else if(e.key==='Enter' && cursor>=0 && results[cursor]){
                e.preventDefault();pick(results[cursor].mint,results[cursor].symbol)
              }
            }}
            value={text}
            autoComplete="off"
            onFocus={e => {setOpen(true);if(ask.mint)e.currentTarget.select()}}
            onBlur={() => setOpen(false)}
            onChange={(e) => {
              const v = e.target.value
              setText(v)
              setOpen(true)
              if (MINT_RE.test(v.trim())) setAsk({ ...ask, mint: v.trim(), label: '' })
              else if (ask.mint) setAsk({ ...ask, mint: '', label: '' })
            }}
          />
          {open && searchNote && <span role="status" className="searchNote">{searchNote}</span>}
            <div className="results" role="listbox" aria-label="Matching tokens" id="matches" hidden={!open||!results.length}>
              {results.map((r,i) => (
                <button type="button" key={r.mint} id={'match-'+i} tabIndex={-1} role="option" aria-selected={cursor===i} className={cursor===i?'on':''} onMouseDown={e=>e.preventDefault()} onClick={() => pick(r.mint, r.symbol)}>
                  {r.image ? <img src={r.image} alt="" /> : <span style={{ width: 22 }} />}
                  <b>{r.symbol}</b>
                  <span className="muted">{r.name}</span>
                  <span className="meta">{usd(r.liquidityUsd)} liquidity · {short(r.mint)}</span>
                </button>
              ))}
            </div>
        </div>
        <div>
          <label className="f" htmlFor="amt">
            Position size
          </label>
          <div className="amount">
            <input id="amt" aria-invalid={!validAmount} className="input num" inputMode="decimal" value={ask.amount} onChange={(e) => setAsk({ ...ask, amount: e.target.value.replace(/[^0-9.]/g, '') })} />
            <Seg value={ask.mode} options={['usd', 'tokens']} onChange={(mode) => setAsk({ ...ask, mode })} fmt={(m) => (m === 'usd' ? 'USD' : 'Tokens')} />
          </div>
          {!validAmount && <div className="inputWarning" role="alert">Enter a positive amount with one decimal point at most.</div>}
        </div>
        <button className="btn accent" disabled={!ready || busy} style={{ padding: '13px 22px' }}>
          {busy ? 'Analysing…' : 'Find my hedge →'}
        </button>
      </form>
      <div className="opts">
        <div className="row">
          <span className="lbl">Examples</span>
          {EXAMPLES.map((e) => (
            <button type="button" key={e.mint} className={'chip' + (ask.mint === e.mint ? ' on' : '')} onClick={() => pick(e.mint, e.symbol)}>
              {e.symbol}
            </button>
          ))}
        </div>
        {holdings && holdings.length > 0 && (
          <div className="row">
            <span className="lbl">Your wallet</span>
            {holdings.slice(0, 8).map((h) => (
              <button type="button" key={h.mint} className={'chip' + (ask.mint === h.mint ? ' on' : '')} onClick={() => pick(h.mint, h.symbol || short(h.mint), String(h.qty))}>
                {h.image && <img src={h.image} alt="" />}
                {h.symbol || short(h.mint)} <span className="muted">{usd(h.valueUsd)}</span>
              </button>
            ))}
          </div>
        )}
        <div className="row">
          <span className="lbl">Protect for</span>
          <Seg value={ask.horizonDays} options={[...new Set([7, 30, 90, ask.horizonDays])].sort((a, b) => a - b)} onChange={(horizonDays) => setAsk({ ...ask, horizonDays })} fmt={(d) => `${d} days`} />
        </div>
        <details className="adv">
          <summary>Model settings</summary>
          <div className="opts" style={{ borderTop: 0, marginTop: 8, paddingTop: 0 }}>
            <div className="row">
              <span className="lbl">History</span>
              <Seg value={ask.lookbackDays} options={[90, 180, 365]} onChange={(lookbackDays) => setAsk({ ...ask, lookbackDays })} fmt={(d) => `${d}d`} />
            </div>
            <div className="row">
              <span className="lbl">Sell up to</span>
              <Seg value={ask.participation} options={[0.05, 0.1, 0.2]} onChange={(participation) => setAsk({ ...ask, participation })} fmt={(p) => `${p * 100}% of daily volume`} />
            </div>
            <div className="row">
              <span className="lbl">Hedge fees</span>
              <input className="input num" style={{ width: 80, padding: '6px 10px' }} value={ask.feeBps} onChange={(e) => setAsk({ ...ask, feeBps: Number(numIn(e.target.value)) || 0 })} />
              <span className="small">bps per side</span>
            </div>
          </div>
        </details>
      </div>
      <button className="expandLimits" type="button" aria-expanded={limits} aria-controls="limits" onClick={()=>setLimits(!limits)}>
        <b>Risk limits</b>
        <span>{ask.allowSelling?'Exit cost ≤ '+(ask.maxExitSlippagePct||'—')+'%':'Sales locked'} · {ask.allowHedging?'Min. variance removed '+(ask.minEffectivenessPct||'—')+'%':'Hedging off'}{ask.mandateConfirmed?' · Confirmed':''}</span>
        <b aria-hidden="true">{limits?'−':'+'}</b>
      </button>
      {!written && !!ask.mandateText && <p className="small">Written instructions attached. {ask.mandateParsed && !ask.mandateBlocking?'Review the limits before confirming.':'Open instructions to review unresolved text.'}</p>}
      <div id="limits" hidden={!limits}>
      <div className="mandate">
        <div>
          <label className="f" htmlFor="limit0">Max exit cost</label>
          <div className="amount">
            <input id="limit0" inputMode="decimal" className="input num" value={ask.maxExitSlippagePct} onChange={(e) => setAsk({ ...ask, maxExitSlippagePct: numIn(e.target.value) })} />
            <span className="small" style={{ alignSelf: 'center' }}>%</span>
          </div>
        </div>
        <div>
          <label className="f" htmlFor="limit1">Max collateral</label>
          <input id="limit1" inputMode="decimal" className="input num" placeholder="no cap" value={ask.maxCollateralUsd} onChange={(e) => setAsk({ ...ask, maxCollateralUsd: numIn(e.target.value) })} />
        </div>
        <div>
          <label className="f" htmlFor="limit2">Min variance removed</label>
          <div className="amount">
            <input id="limit2" inputMode="decimal" className="input num" value={ask.minEffectivenessPct} onChange={(e) => setAsk({ ...ask, minEffectivenessPct: numIn(e.target.value) })} />
            <span className="small" style={{ alignSelf: 'center' }}>%</span>
          </div>
        </div>
        <div>
          <label className="f" htmlFor="limit3">Hedge carry (%/yr)</label>
          <input id="limit3" inputMode="decimal" className="input num" placeholder="unknown" value={ask.carryPctYear} onChange={(e) => setAsk({ ...ask, carryPctYear: e.target.value.replace(/[^0-9.-]/g, '') })} />
        </div>
        <div>
          <label className="f" htmlFor="limit4">Max total cost</label>
          <input id="limit4" inputMode="decimal" className="input num" placeholder="no budget" value={ask.maxTotalCostUsd} onChange={(e) => setAsk({ ...ask, maxTotalCostUsd: numIn(e.target.value) })} />
        </div>
        <div>
          <label className="f" htmlFor="limit5">Max leverage</label>
          <div className="amount">
            <input id="limit5" inputMode="decimal" className="input num" value={ask.maxLeverage} onChange={(e) => setAsk({ ...ask, maxLeverage: numIn(e.target.value) })} />
            <span className="small" style={{ alignSelf: 'center' }}>x</span>
          </div>
        </div>
        <div className="allowed">
          <label className="f">Allowed</label>
          <label className="tick">
            <input type="checkbox" checked={ask.allowSelling} onChange={(e) => setAsk({ ...ask, allowSelling: e.target.checked })} /> Selling
          </label>
          <label className="tick">
            <input type="checkbox" checked={ask.allowHedging} onChange={(e) => setAsk({ ...ask, allowHedging: e.target.checked })} /> Hedging
          </label>
        </div>
        <p className="mandate-sentence">
          Protect this position for {ask.horizonDays} days. {ask.allowSelling ? `Never pay more than ${ask.maxExitSlippagePct || '—'}% to exit` : 'Do not sell'}, {ask.allowHedging ? (ask.maxCollateralUsd ? `never post more than ${usd(Number(ask.maxCollateralUsd), false)} collateral or use more than ${ask.maxLeverage || 10}x` : `no collateral cap, at most ${ask.maxLeverage || 10}x`) : 'do not hedge'}
          {ask.maxTotalCostUsd ? `, spend no more than ${usd(Number(ask.maxTotalCostUsd), false)} in total` : ''}
          {ask.allowHedging ? `, and only hedge with an instrument that removed at least ${ask.minEffectivenessPct || '—'}% of variance on held-out days.` : '.'}{' '}
          {ask.allowHedging && (ask.carryPctYear ? `Hedge carry: ${ask.carryPctYear}% a year (your rate).` : <span className="small">Enter the venue's borrow or funding rate (Jupiter Perps shows it) so a hedge can pass your policy.</span>)}
        </p>
        <label className="confirm mandate-confirm">
          <input
            type="checkbox"
            checked={ask.mandateConfirmed}
            disabled={!!ask.mandateText.trim() && (!ask.mandateParsed || ask.mandateBlocking > 0)}
            onChange={(e) => setAsk({ ...ask, mandateConfirmed: e.target.checked })}
          />
          <span>
            {ask.mandateText.trim() && !ask.mandateParsed
              ? 'Press Fill the form, then check the fields before confirming.'
              : ask.mandateText.trim() && ask.mandateBlocking
                ? 'Fix the conflicts and unread instructions in red before confirming. Until then no sale can be approved.'
                : ask.mandateText.trim()
                  ? <><b>I confirm this mandate</b>, and the fields match what I wrote. No sale is approved without this, and changing any limit clears it.</>
                  : <><b>I confirm this mandate.</b> No sale is approved without this, and changing any limit clears it.</>}
          </span>
        </label>
      </div>
      <button className="btn accent rerun" type="button" disabled={!ready||busy} onClick={onRun}>{busy?'Analyzing…':'Analyze with these limits →'}</button>
      </div>
    </section>
  )
}

// ---------- results ----------
const STATE_LABEL = { verified: 'Policy passed', conditional: 'Conditional', rejected: 'Rejected' } as const
// Swings change from variance removed. Negative = the hedge made swings bigger.
const swings = (v: number | null | undefined) => (v == null || !Number.isFinite(v) ? '—' : v >= 0 ? `cuts swings ${pct(v, 0)}` : `adds ${pct(-v, 0)} to swings`)
const cut = (v: number | null | undefined) => (v == null || !Number.isFinite(v) ? '—' : v >= 0 ? pct(v, 0) : `adds ${pct(-v, 0)}`)
const volCutOf = (vr: number | null | undefined) => (vr == null || !Number.isFinite(vr) ? null : 1 - Math.sqrt(Math.max(0, 1 - Math.min(1, vr))))
// Inside the synthetic demo every data badge says so: simulated paths are never labelled as market history or quotes.
const Synthetic = createContext(false)
const QuoteSource = createContext('Market')
const precise = (n:number) => n.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})
function gap(n:number){
  return n===0?'At market price':'$'+precise(Math.abs(n))+(n<0?' above':' below')+' market'
}
function ExitDetails({a, refresh, busy}:{a:Analysis;refresh:()=>void;busy:boolean}){
  const source=useContext(QuoteSource)
  const curve=a.exit.curve
  const count=curve.filter(q=>!q.error && Number(q.outUsd)>0).length
  const missing=curve.find(q=>q.error)
  const slice=a.exit.slow?.sliceQuote
  const failed=missing || (slice?.error?slice:null)
  return <div id="exitcurve" className="card section">
    <h3>Exit curve · {source}</h3>
    <h2>{count} of {curve.length} exit quotes available</h2>
    <p className="sub">Quoted proceeds against CoinGecko’s market price. Each size is a separate request. Prices can change before execution.</p>
    <div className="sizes">{curve.map(q=><div key={q.fraction}>
      <small>Sell {pct(q.fraction,0)}</small>
      <strong>{q.outUsd!=null&&!q.error?'$'+precise(q.outUsd):'Unavailable'}</strong>
      <span>{q.costUsd!=null?gap(q.costUsd):'No estimate'}</span>
    </div>)}</div>
    {failed && <div className="notice" role="status">{!missing?'Daily slice unavailable. ':''}{failed.message||'Some routes could not be priced.'} Missing quotes are excluded.</div>}
    {count>0&&<ExitCurve curve={curve} width={1080} />}
    <button type="button" className="btn ghost sm" disabled={busy} onClick={refresh}>Refresh analysis</button>
  </div>
}
function Tag({ kind }: { kind: 'historical' | 'live' | 'paper' | 'tx' }) {
  const synthetic = useContext(Synthetic)
  if (synthetic) return <span className="tag tag-paper">Simulated data</span>
  const t = { historical: 'Historical data', live: 'Live quote', paper: 'Paper only', tx: 'Real transaction' }[kind]
  return <span className={'tag tag-' + kind}>{t}</span>
}

function Verdict({ a }: { a: Analysis }) {
  const source=useContext(QuoteSource)
  const sym = a.token.symbol
  const sell = a.exit.sellNow
  const best = a.best,
    hedge = a.hedges.find((h) => h.symbol === best?.symbol)
  const hold = a.options.find((o) => o.id === 'hold')!
  const rec = a.options.find((o) => o.recommended)
  const hedgeOpt = a.options.find((o) => o.id === 'hedge')
  const works = best && best.grade !== 'none' && best.decay.status !== 'broken'
  return (
    <section className="verdict">
      <div className={'verdictHead'+(rec?'':' caution')}>
        <div>
          <div className="eyebrow">{sym} / {a.params.horizonDays}-day decision</div>
          <h2>{rec?.label??'No plan meets your limits'}</h2>
          <p>{rec?<>{rec.costUsd<0?'Above market':'Estimated cost'} <b>{usd(Math.abs(rec.costUsd),false)}</b> · {usd(a.position.valueUsd,false)} position</>:a.options.find(o=>o.state!=='verified'&&o.reasons.length)?.reasons[0]??'Review the rejected plans below.'}</p>
        </div>
        <div className="riskChange">
          <span>Modeled downside · 95% estimate</span>
          <strong>{usd(hold.riskUsd,false)}{rec&&<> <i>→</i> <em>{usd(rec.riskUsd,false)}</em></>}</strong>
          <small>{rec?'Hold compared with selected plan':'Unhedged exposure'} · Losses can be larger</small>
        </div>
      </div>
      <div className="reason">
        {sell.costUsd!=null?<>The full exit quote is <b>{gap(sell.costUsd)}</b>. </>:'No usable quote for the full position. '}
        {works?<>A {best!.symbol} short reduced daily swings by <b>{pct(best!.volCut,0)}</b> in the evaluation period. </>:best?.decay.status==='broken'?<>The {best.symbol} relationship broke down recently. </>:'No tested hedge met the tracking criteria. '}
        {hedgeOpt && hedgeOpt.state!=='verified' && hedgeOpt.reasons[0] && <span><b>Hedge {hedgeOpt.state}. </b>{hedgeOpt.reasons[0]}</span>}
      </div>
      {a.direct && (
        <div className="notice">
          <b>{sym} has its own perps</b> on {a.direct.venues.map((v) => v.venue).join(', ')} ({usd(a.direct.openInterestUsd)} open interest). If you are free to short it, a direct short is the cleaner hedge. The proxy analysis below is for holders who can't or won't.
        </div>
      )}
      <div className="stats">
        <div className="stat">
          <div className="k">Position</div>
          <div className="v">{usd(a.position.valueUsd)}</div>
          <div className="d">
            {qty(a.position.qty)} {sym} at {price(a.token.priceUsd)}
          </div>
        </div>
        <div className="stat">
          <div className="k">Full exit · {source}</div>
          <div className="v hl">{sell.outUsd!=null?'$'+precise(sell.outUsd):'No quote'}</div>
          <div className="d">{sell.costUsd!=null?gap(sell.costUsd):'Exit cost unknown'}</div>
        </div>
        <div className="stat">
          <div className="k">{a.params.horizonDays}-day risk, unhedged</div>
          <div className="v">{usd(hold.riskUsd)}</div>
          <div className="d">95% one-sided · {pct(a.history.volAnnual, 0)} annual volatility</div>
        </div>
        <div className="stat">
          <div className="k">Top candidate</div>
          <div className="v">{hedge && hedge.grade !== 'none' ? `${hedge.symbol} × ${num(hedge.beta)}` : 'None'}</div>
          <div className="d">{hedge && !hedge.insufficient ? (hedge.grade === 'none' ? 'no perp tracks it' : `${swings(hedge.volCut)} · ${hedge.decay.status}`) : 'not enough history'}</div>
        </div>
      </div>
    </section>
  )
}

function OptionsCard({ a }: { a: Analysis }) {
  const [sel, setSel] = useState<string | undefined>(a.options.find((o) => o.recommended)?.id)
  return (
    <div id="strategies" className="card section">
      <h3>Strategy desk</h3>
      <h2>Every choice, checked against your mandate</h2>
      <p className="sub">
        All strategies are measured over the same {a.params.horizonDays} days. Risk is the loss you would exceed only 1 time in 20. Only strategies that <b>pass your policy</b>, with every cost known, can be recommended, mark others as dominated, or be sold. Each lists where its cost inputs came from.
      </p>
      <div className="grid2">
        <div>
          <Frontier options={a.options} selected={sel} onSelect={setSel} />
          <div className="legend">
            <span><i style={{ background: 'var(--accent)' }} />recommended</span>
            <span><i style={{ background: 'var(--ink)' }} />policy passed</span>
            <span><i style={{ background: '#fff', border: '2px solid var(--ink)' }} />conditional</span>
            <span><i style={{ background: '#fff', border: '2px dashed #b9b5aa' }} />rejected</span>
          </div>
        </div>
        <div className="tbl">
          <table>
            <thead>
              <tr>
                <th>Strategy</th>
                <th className="n">Cost</th>
                <th className="n">Risk left</th>
              </tr>
            </thead>
            <tbody>
              {a.options.map((o) => (
                <tr key={o.id} className={'click' + (sel === o.id ? ' sel' : '') + (o.state === 'rejected' ? ' rejected' : '')} onClick={() => setSel(o.id)}>
                  <td>
                    <div style={{ fontWeight: 650 }}>{o.label}</div>
                    <div className="row" style={{ gap: 4, marginTop: 4 }}>
                      {o.recommended && <span className="badge b-best">Recommended</span>}
                      {!o.baseline && <span className={'badge b-' + o.state}>{STATE_LABEL[o.state]}</span>}
                      {o.baseline && <span className="badge b-dom">Baseline</span>}
                      {o.dominated && o.state !== 'rejected' && <span className="badge b-dom">Dominated</span>}
                      {o.costUsd < 0 && <span className="badge b-verified">Funding pays the short</span>}
                    </div>
                    {sel === o.id && o.reasons.length > 0 && (
                      <ul className="why">
                        {o.reasons.map((r) => (
                          <li key={r}>{r}</li>
                        ))}
                      </ul>
                    )}
                    {sel === o.id && o.assumptions.length > 0 && (
                      <ul className="why assume">
                        {o.assumptions.map((r) => (
                          <li key={r}>Assumes: {r}</li>
                        ))}
                      </ul>
                    )}
                    {sel === o.id && o.inputs && o.inputs.length > 0 && (
                      <div className="inputs">
                        {o.inputs.map((i) => (
                          <span key={i.label} className={'src src-' + (i.source ?? 'unknown').split(/[ ,]/)[0]}>
                            {i.label}: {i.source ?? 'unknown'}
                          </span>
                        ))}
                      </div>
                    )}
                  </td>
                  <td className="n">{usd(o.costUsd)}</td>
                  <td className="n">{usd(o.riskUsd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="small">Tap a strategy to see why it passed or failed.</p>
        </div>
      </div>
    </div>
  )
}

function HedgeTicket({ a }: { a: Analysis }) {
  const [copied, setCopied] = useState(false)
  const t = a.ticket
  const h = a.hedges.find((x) => x.symbol === t?.symbol)
  const skipped = a.best?.skipped ?? []
  if (!t || !h || h.grade === 'none')
    return (
      <div className="card">
        <h3>Hedge ticket</h3>
        <h2>No hedge worth opening</h2>
        <p className="sub">
          {h ? `${h.symbol}, the closest instrument, ${swings(h.volCut)} for ${a.token.symbol} on held-out days.` : 'Not enough overlapping history to size a hedge.'} A short would add carry and liquidation risk without protecting you.
        </p>
        {skipped.length > 0 && <p className="small">Passed over: {skipped.map((x) => `${x.symbol} (${x.why})`).join('; ')}.</p>}
      </div>
    )
  const H = a.params.horizonDays
  const opt = a.options.find((o) => o.id === 'hedge')
  const text = `UNSHORTABLE hedge plan\nShort ${h.symbol} perpetual on ${t.execution?.venue ?? 'a perp venue'}: ${usd(t.notionalUsd, false)} notional${t.units ? ` (${num(t.units, 2)} ${h.symbol})` : ''}\nHedge ratio ${num(h.beta)} (last ${h.walkForward.window} days), reset every ${t.rebalanceDays} days, against ${usd(a.position.valueUsd, false)} of ${a.token.symbol}\nLeverage ${num(t.leverage, 1)}x, collateral ${usd(t.collateralUsd, false)}, liquidation if ${h.symbol} rises about ${pct(t.liquidationMove, 0)}\nHeld-out test: ${swings(h.volCut)}; recent status: ${h.decay.status}\nEvidence hash: ${a.evidence.sha256}`
  return (
    <div className="card">
      <h3>Hedge ticket {opt && <span className={'badge b-' + opt.state} style={{ marginLeft: 6 }}>{STATE_LABEL[opt.state]}</span>}</h3>
      <h2>
        Short {h.symbol}, {usd(t.notionalUsd)}
      </h2>
      <p className="sub">
        Hedge ratio {num(h.beta)}, fitted on the last {h.walkForward.window} days and reset every {t.rebalanceDays} days: each 1% move in {h.symbol} has moved {a.token.symbol} about {num(h.beta, 1)}%.
      </p>
      <dl className="ticket">
        <dt>Open on</dt>
        <dd>{t.execution?.venue ?? 'no venue found'}</dd>
        <dt>Size</dt>
        <dd>{t.units != null ? `${num(t.units, t.units < 10 ? 3 : 1)} ${h.symbol}` : '—'} at {price(h.price)}</dd>
        <dt>Leverage {a.mandate.maxCollateralUsd ? '(fits your collateral cap)' : '(no cap: fully collateralised)'}</dt>
        <dd>{num(t.leverage, 1)}x</dd>
        <dt>Collateral</dt>
        <dd>{usd(t.collateralUsd)}</dd>
        <dt>Liquidated if {h.symbol} rises</dt>
        <dd>~{pct(t.liquidationMove, 0)}</dd>
        <dt>Biggest 30-day rise in {a.params.lookbackDays}d</dt>
        <dd style={{ color: t.maxRise30 >= t.liquidationMove ? 'var(--bad)' : undefined }}>{pct(t.maxRise30, 0)}</dd>
        <dt>Fees, open and close · resets</dt>
        <dd>
          {usd(t.feesUsd)} · {usd(t.rebalanceFeesUsd)}
        </dd>
        <dt>Carry over {H} days</dt>
        <dd>{t.carry.perDayUsd != null ? (t.carry.perDayUsd * H <= 0 ? `+${usd(-t.carry.perDayUsd * H)} to you` : usd(t.carry.perDayUsd * H)) : 'unknown'}</dd>
      </dl>
      {!t.governor.ok && <div className="err" style={{ marginTop: 12, fontWeight: 500 }}>{t.governor.reason}</div>}
      {t.carry.status === 'unknown' && (
        <div className="note">
          {t.execution?.costModel === 'borrow' ? `${t.execution.venue} charges an hourly borrow fee instead of funding (shown on its trade form). ` : ''}Enter the rate as "Hedge carry" in your mandate to verify this hedge.
        </div>
      )}
      {t.carry.status === 'assumed' && <div className="note">Carry from {t.carry.label}. CoinGecko does not document funding units, so this stays conditional until the operator confirms them.</div>}
      {t.carry.status === 'known' && t.carry.label && <div className="note info">Carry from {t.carry.label}, held at today's rate.</div>}
      <div className="actions">
        {t.execution?.url && (
          <a className="btn" href={t.execution.url} target="_blank" rel="noreferrer">
            Open on {t.execution.venue} ↗
          </a>
        )}
        <button
          className="btn ghost"
          onClick={() => {
            navigator.clipboard?.writeText(text).then(() => {
              setCopied(true)
              setTimeout(() => setCopied(false), 1500)
            })
          }}
        >
          {copied ? 'Copied' : 'Copy ticket'}
        </button>
      </div>
      {t.execution && <p className="small">Venue confirmed: {t.execution.confirmedBy}. UNSHORTABLE does not open positions.</p>}
      {skipped.length > 0 && <p className="small">Passed over: {skipped.map((x) => `${x.symbol} (${x.why})`).join('; ')}.</p>}
    </div>
  )
}

// The only real transaction: one sell order, built only from a server-signed approval of a VERIFIED selling strategy,
// re-checked against the mandate on a fresh quote, and confirmed against the chain after it lands.
function gapSavings(full:number,slice:number,days:number){
  const diff=full-Math.max(0,slice)*days
  return diff===0?'Same estimate':(diff>0?'Saves ':'Costs an extra ')+usd(Math.abs(diff))
}
function SellTicket({ a, conn, holding, onRerun, busy }: { a: Analysis; conn: Conn; holding: Holding | null; onRerun: (extra?: Record<string, unknown>) => void; busy: boolean }) {
  const source=useContext(QuoteSource)
  const s = a.exit.slow
  const auth = a.authorization
  const [modal, setModal] = useState<null | Awaited<ReturnType<typeof api.order>>>(null)
  const [state, setState] = useState<{ busy?: string; err?: string; sig?: string; settlement?: Settlement }>({})
  const sliceTokens = s ? a.position.qty / s.days : 0
  const sliceCost = s?.sliceQuote?.costUsd
  const addr = conn?.account.address
  const bound = auth.allowed && auth.wallet && addr && auth.wallet !== addr
  const needsWallet = auth.allowed && !auth.wallet && !!addr
  const holdsEnough = auth.allowed && !!holding && holding.qty >= auth.amount * 0.999999
  const block = !auth.allowed
    ? auth.reason
    : !auth.live
      ? auth.liveReason ?? 'Live selling is turned off on this server'
      : !conn
      ? 'Connect the wallet that holds this token'
      : bound || needsWallet
        ? 'Re-run the analysis with this wallet connected to approve a sale from it'
        : !holding
          ? `This wallet holds no ${a.token.symbol}`
          : !holdsEnough
            ? 'Wallet balance is below the approved amount'
            : ''
  async function prepare() {
    if (!auth.allowed || !conn) return
    setState({ busy: 'Re-checking your mandate with a fresh quote…' })
    try {
      const o = await api.order({ authorization: auth.token, taker: conn.account.address })
      setModal(o)
      setState({})
    } catch (e) {
      setState({ err: (e as ApiError).message })
    }
  }
  async function sign() {
    if (!modal || !conn) return
    setState({ busy: 'Approve in your wallet…' })
    try {
      const signed = await signTransaction(conn.wallet, conn.account, fromBase64(modal.transaction))
      setState({ busy: 'Sending, then confirming on-chain…' })
      const r = await api.execute({ requestId: modal.requestId, signedTransaction: toBase64(signed) })
      setModal(null)
      setState({ sig: r.signature, settlement: r.settlement, err: r.status !== 'Success' ? r.error || 'The swap provider did not report success. Check your wallet before trying again.' : undefined })
    } catch (e) {
      setModal(null)
      setState({ err: e instanceof ApiError ? e.message : walletError(e) })
    }
  }
  async function recheck() {
    if (!state.sig) return
    try {
      const r = await api.status(state.sig)
      setState((x) => ({ ...x, settlement: r.settlement }))
    } catch (e) {
      setState((x) => ({ ...x, err: (e as ApiError).message }))
    }
  }
  const st = state.settlement
  return (
    <div className="card">
      <h3>
        Sell slowly <Tag kind={auth.allowed&&auth.live?"tx":"paper"} />
      </h3>
      {s ? (
        <>
          <h2>{s.days <= 1 ? 'Small enough to sell today' : `${s.days} days at ${pct(s.participation, 0)} of a typical day`}</h2>
          <p className="sub">
            {s.days <= 1
              ? `The whole position is under ${pct(s.participation, 0)} of a typical day's volume (${usd(a.volume.usedUsd)}).`
              : `Sell about ${usd(s.sliceUsd)} a day: slice 1 now, then one at each daily close. Sized on ${usd(a.volume.usedUsd)} a day: the lower of 24h volume and a typical day, so one spiky day can't stretch the plan.`}
          </p>
          <dl className="ticket">
            <dt>Daily slice</dt>
            <dd>
              {qty(sliceTokens)} {a.token.symbol} · {usd(s.sliceUsd)}
            </dd>
            <dt>Slice vs. market ({source})</dt>
            <dd>{sliceCost != null ? gap(sliceCost) : 'no quote'}</dd>
            <dt>vs. selling all now</dt>
            <dd className="hl">{a.exit.sellNow.costUsd != null && sliceCost != null && s.days > 1 ? gapSavings(a.exit.sellNow.costUsd, sliceCost, s.days) : '—'}</dd>
            <dt>24h volume · typical day</dt>
            <dd>
              {usd(a.volume.h24Usd)} · {usd(a.volume.usedUsd)}
            </dd>
          </dl>
        </>
      ) : (
        <>
          <h2>No sell plan</h2>
          <p className="sub">{a.exit.slowUnavailable ?? 'No volume data to size a sell schedule.'}</p>
        </>
      )}
      <div className={'guard ' + (auth.allowed ? 'ok-g' : 'no-g')}>
        {auth.allowed ? (
          <>
            <b>{auth.live ? 'Approved by your mandate:' : 'Your mandate would approve:'}</b> {auth.label.toLowerCase()} ({qty(auth.amount)} {a.token.symbol}), only if a fresh quote costs at most {pct(auth.maxCostPct, 0)}{auth.costBudgetUsd != null ? ` and no more than ${usd(auth.costBudgetUsd, false)} (this order's share of your cost budget)` : ''}. Approval expires {new Date(auth.expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
            {auth.wallet ? ` and is bound to ${short(auth.wallet)}` : ''}.
          </>
        ) : (
          <>
            <b>No sale approved.</b> {auth.reason}. UNSHORTABLE will not build an order your mandate rejects.
          </>
        )}
      </div>
      {auth.allowed && !auth.live && <p className="small">{auth.liveReason}. Use a protection session to follow the plan.</p>}
      {a.budgetPlan && (
        <div className="note">
          <b>Active budget plan for this wallet:</b> {usd(a.budgetPlan.spentUsd, false)} of {usd(a.budgetPlan.budgetUsd, false)} used by {a.budgetPlan.sold} sale{a.budgetPlan.sold === 1 ? '' : 's'}, until {date(a.budgetPlan.endsAt / 1000)}. It binds every sale of {a.token.symbol} from this wallet, with or without a budget in this analysis.
          {a.mandate.maxTotalCostUsd != null && a.mandate.maxTotalCostUsd !== a.budgetPlan.budgetUsd && (
            <>
              {' '}
              <button className="linkbtn" disabled={busy} onClick={() => onRerun({ replaceBudgetPlan: true })}>
                Replace it with {usd(a.mandate.maxTotalCostUsd, false)}
              </button>{' '}
              (earlier spending still counts).
            </>
          )}
        </div>
      )}
      <div className="actions">
        {(bound || needsWallet) && (
          <button className="btn ghost" onClick={() => onRerun()} disabled={busy}>
            Re-run for this wallet
          </button>
        )}
        <button className="btn" disabled={!!block || !!state.busy} onClick={prepare} title={block}>
          {!auth.allowed ? 'Blocked by your mandate' : !auth.live ? 'Live selling is off' : `${auth.label} with my wallet`}
        </button>
      </div>
      {block && auth.allowed && auth.live && <p className="small">{block}.</p>}
      {state.busy && <p className="small">{state.busy}</p>}
      {state.err && <div className="err" style={{ marginTop: 10 }}>{state.err}</div>}
      {state.sig && (
        <div className={st?.status === 'confirmed' ? 'ok' : st?.status === 'pending' ? 'note' : 'err'} style={{ marginTop: 10 }}>
          {st?.status === 'confirmed' ? (
            <>
              Confirmed on-chain: received {usd(st.receivedUsd, false)} USDC ({pct(st.costPct)} below market).{' '}
            </>
          ) : st?.status === 'pending' ? (
            <>
              Sent. Not yet confirmed on-chain.{' '}
              <button className="linkbtn" onClick={recheck}>
                Check again
              </button>{' '}
            </>
          ) : (
            <>Settlement check: {st?.status ?? 'unknown'}{st?.issues?.length ? ` (${st.issues.join('; ')})` : ''}. </>
          )}
          <a href={`https://solscan.io/tx/${state.sig}`} target="_blank" rel="noreferrer">
            View on Solscan ↗
          </a>
        </div>
      )}
      {modal && auth.allowed && (
        <div className="modal-bg" onClick={() => setModal(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3>Confirm sale</h3>
            <p className="big">
              {qty(auth.amount)} {a.token.symbol} → ~{usd(modal.outUsd, false)} USDC
            </p>
            <p className="sub">
              Fresh quote costs {pct(modal.costPct)}, inside your {pct(auth.maxCostPct, 0)} limit. The transaction will not pay out less than {usd(modal.minOutUsd, false)} (your floor: {usd(modal.floorUsd, false)}). Your wallet shows it before you approve.
            </p>
            <dl className="ticket approval">
              <dt>Signed approval for</dt>
              <dd>{LABEL[modal.approval.strategy]}</dd>
              <dt>Amount</dt>
              <dd>
                {qty(auth.amount)} {a.token.symbol}
              </dd>
              <dt>Max cost{modal.approval.costBudgetUsd != null ? ' · budget' : ''} · floor</dt>
              <dd>
                {pct(modal.approval.maxCostPct, 1)}
                {modal.approval.costBudgetUsd != null ? ` · ${usd(modal.approval.costBudgetUsd, false)}` : ''} · {usd(modal.floorUsd, false)}
              </dd>
              <dt>Wallet</dt>
              <dd>{modal.approval.wallet ? short(modal.approval.wallet) : 'any'}</dd>
              <dt>Valid until</dt>
              <dd>
                {new Date(modal.approval.expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })} · order {modal.expiresInSec}s
              </dd>
              <dt>Evidence</dt>
              <dd className="hash">{modal.approval.evidence.slice(0, 16)}…</dd>
            </dl>
            {modal.approval.budgetUsed && (
              <p className="small">
                Total cost budget: {usd(modal.approval.budgetUsed.spentUsd, false)} of {usd(modal.approval.budgetUsed.budgetUsd, false)} used by {modal.approval.budgetUsed.sold} earlier sale{modal.approval.budgetUsed.sold === 1 ? '' : 's'} in this plan.
              </p>
            )}
            <p className="small">Used once: signing this uses up the approval. The next slice needs a fresh analysis.</p>
            <div className="actions">
              <button className="btn accent" onClick={sign} disabled={!!state.busy}>
                Sign in wallet
              </button>
              <button className="btn ghost" onClick={() => setModal(null)}>
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function HedgeFinder({ a, sel, setSel }: { a: Analysis; sel: string; setSel: (s: string) => void }) {
  const h = a.hedges.find((x) => x.symbol === sel && !x.insufficient)
  return (
    <div className="card section">
      <h3>
        Hedge finder <Tag kind="historical" />
      </h3>
      <h2>Which liquid perp actually tracks {a.token.symbol}?</h2>
      <p className="sub">
        Walk-forward test: the hedge ratio is fitted on the previous days only and held, exactly as you would run it. Instruments are <b>ranked</b> on the older half of the test and <b>graded</b> on the recent half, with separate checks for recent breakdowns, venue availability and collateral. These checks can affect the final choice.
      </p>
      <div className="tbl">
        <table>
          <thead>
            <tr>
              <th>Instrument</th>
              <th className="n">Ratio</th>
              <th className="n hide-sm">Cut, ranking half</th>
              <th className="n">Held-out cut</th>
              <th className="n hide-sm">Last 30 days</th>
              <th className="hide-sm">Ratio over time</th>
              <th className="hide-sm">Open on</th>
              <th>Verdict</th>
            </tr>
          </thead>
          <tbody>
            {a.hedges.map((x) =>
              x.insufficient ? (
                <tr key={x.symbol}>
                  <td>{x.symbol}</td>
                  <td colSpan={7} className="muted">
                    {x.stale ? 'Price data is stale' : x.reason ?? `Only ${x.days} overlapping days`}
                  </td>
                </tr>
              ) : (
                <tr key={x.symbol} className={'click' + (sel === x.symbol ? ' sel' : '')} onClick={() => setSel(x.symbol)}>
                  <td style={{ fontWeight: 700 }}>{x.symbol}</td>
                  <td className="n">{num(x.beta)}</td>
                  <td className="n hide-sm muted">{cut(volCutOf(x.walkForward.selectionVarianceRemoved))}</td>
                  <td className="n" style={{ fontWeight: 700, color: (x.volCut ?? 0) < 0 ? 'var(--bad)' : undefined }}>
                    {cut(x.volCut)}
                  </td>
                  <td className="n hide-sm" style={{ color: x.decay.status === 'broken' ? 'var(--bad)' : x.decay.status === 'weakening' ? 'var(--warn)' : undefined }}>
                    {pct(x.walkForward.recentVarianceRemoved, 0)}
                  </td>
                  <td className="hide-sm">
                    <span style={{ whiteSpace: 'nowrap' }}>
                      <Spark values={x.rolling.map((r) => r.beta)} ref0={0} w={84} /> <span className="small">{x.betaRange ? `${num(x.betaRange[0], 1)}–${num(x.betaRange[1], 1)}` : ''}</span>
                    </span>
                  </td>
                  <td className="small hide-sm">{x.execution?.venue ?? 'no venue'}</td>
                  <td>
                    <span className={'badge b-' + (x.negativeBeta ? 'rejected' : x.decay.status === 'broken' && x.grade !== 'none' ? 'rejected' : x.grade)}>
                      {x.negativeBeta ? 'Moves against' : x.decay.status === 'broken' && x.grade !== 'none' ? 'Broken' : x.grade === 'strong' ? 'Strong' : x.grade === 'partial' ? 'Partial' : 'None'}
                    </span>
                  </td>
                </tr>
              ),
            )}
          </tbody>
        </table>
      </div>
      <p className="small">Swing cut = drop in daily volatility with the hedge on ("adds" means the hedge made swings bigger). The ranking half is shown for transparency only; the grade and every decision use the held-out half.</p>
      {h && (
        <details className="more" open>
          <summary>{h.symbol} in detail</summary>
          <div className="grid2" style={{ marginTop: 12 }}>
            <div>
              <Scatter hedge={h} token={a.token.symbol} />
              <div className="legend">
                <span>
                  <i style={{ background: 'rgba(20,20,20,0.35)' }} />
                  one day ({h.days} days)
                </span>
                <span>
                  <i style={{ background: 'var(--accent)' }} />
                  current hedge ratio {num(h.beta)}
                </span>
              </div>
            </div>
            <div>
              <dl className="ticket">
                <dt>Days: ranking half · held-out half</dt>
                <dd>
                  {h.walkForward.selectionDays} · {h.walkForward.heldOutDays}
                </dd>
                <dt>Variance removed, held-out</dt>
                <dd>{pct(h.walkForward.varianceRemoved, 0)}</dd>
                <dt>Daily swings, held-out</dt>
                <dd>{swings(h.volCut)}</dd>
                <dt>Ratio reset every</dt>
                <dd>{h.walkForward.rebalance} days</dd>
                <dt>Ratio: full history / last {h.walkForward.window} days</dt>
                <dd>
                  {num(h.betaFullSample)} / {num(h.beta)}
                </dd>
                {h.downside && (
                  <>
                    <dt>On {h.symbol}'s worst 10% of days</dt>
                    <dd>
                      {h.symbol} {pct(h.downside.hedgeMove)} · {a.token.symbol} {pct(h.downside.tokenMove)}
                    </dd>
                  </>
                )}
              </dl>
              <p className="small" style={{ marginTop: 12 }}>
                {h.negativeBeta ? `${h.symbol} has moved against ${a.token.symbol}: a short would add risk, so it is never offered.` : `${h.decay.note}.`}
              </p>
            </div>
          </div>
        </details>
      )}
    </div>
  )
}

function DecayCard({ a }: { a: Analysis }) {
  const h = a.hedges.find((x) => x.symbol === a.best?.symbol)
  if (!h || h.insufficient || (h.grade === 'none' && h.decay.status !== 'broken')) return null
  const tone = h.decay.status === 'broken' ? 'b-rejected' : h.decay.status === 'weakening' ? 'b-conditional' : 'b-verified'
  const flagged = h.walkForward.timeline.filter((d) => d.status !== 'stable').length
  return (
    <div className="card section">
      <h3>
        Hedge decay monitor <Tag kind="historical" />
      </h3>
      <h2>Is the {h.symbol} hedge still working?</h2>
      <div className="decay-status">
        <span className={'badge ' + tone}>{h.decay.status}</span>
        <span className="small">
          {h.decay.note}
          {h.decay.since ? ` (since ${date(h.decay.since)})` : ''}.
        </span>
      </div>
      <p className="sub">
        Line: variance removed in each rolling 30-day window. Strip: what the monitor would have said on each day, using only data up to that day. Below 10% it rejects the hedge, even if the long-run history looks good. It warned on {flagged} of the last {h.walkForward.timeline.length} days.
      </p>
      <DecayChart rolling={h.walkForward.rolling} min={a.mandate.minEffectiveness} timeline={h.walkForward.timeline} width={1080} />
      <div className="legend">
        <span><i style={{ background: '#cfe9da' }} />stable</span>
        <span><i style={{ background: '#f6d58a' }} />weakening</span>
        <span><i style={{ background: '#e5484d' }} />broken</span>
      </div>
    </div>
  )
}

const LABEL: Record<Option['id'], string> = { hold: 'Hold', sell_now: 'Sell now', sell_slow: 'Sell slowly', hedge: 'Hedge', hedge_sell_slow: 'Hedge + sell' }
function ReplayCard({ a }: { a: Analysis }) {
  const r = a.replay
  const title = useContext(Synthetic) ? 'Simulated replay' : 'Historical replay'
  if (!r) return null
  if (!r.windows)
    return (
      <div className="card section">
        <h3>
          {title} <Tag kind="historical" />
        </h3>
        <h2>Not enough history to replay {r.horizonDays}-day windows</h2>
        <p className="sub">{r.reason} Choose a shorter protection period or a longer history.</p>
      </div>
    )
  const rows = a.options.filter((o) => r.summary[o.id])
  const st = (id: Option['id']) => r.summary[id] as ReplayStat
  const led = r.ledger
  const pick = led.rows.filter((d, i) => d.event || i === led.rows.length - 1 || d.day % 5 === 0)
  const colors: Partial<Record<Option['id'], string>> = { hold: '#9a958a', sell_slow: '#2b5fd9', hedge: '#1f8a4c', hedge_sell_slow: 'var(--accent)' }
  const series = (Object.keys(r.paths) as Option['id'][])
    .filter((k) => k !== 'sell_now' && colors[k])
    .map((k) => ({ label: LABEL[k], values: r.paths[k]!, color: colors[k]!, dash: k === 'hold', bold: k === led.strategy }))
  const last = led.rows[led.rows.length - 1]
  return (
    <div className="card section">
      <h3>
        {title} <Tag kind="historical" />
      </h3>
      <h2>How each strategy would have played out</h2>
      <p className="sub">
        {r.windows} overlapping {r.horizonDays}-day windows from {date(r.from)} to {date(r.to)}, one every {r.step} days. Every strategy runs through the same ledger: hedge ratio fitted only on earlier days and reset every {r.rebalance} days, fees on every trade, carry{r.carryIncluded ? '' : ' (left out until you enter it)'}, collateral {r.collateralBudget ? `kept within your ${usd(r.collateralBudget)} cap at every reset` : 'topped up as needed (no cap set)'}, and liquidation checked on daily closes, an approximation (intraday moves can liquidate earlier). Exit costs use today's quotes, because past order books are not available.
      </p>
      <div className="tbl">
        <table>
          <thead>
            <tr>
              <th>Strategy</th>
              <th className="n">Typical result</th>
              <th className="n">Bad case (1 in 20)</th>
              <th className="n hide-sm">Worst window</th>
              <th className="n">Beat holding</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((o) => (
              <tr key={o.id}>
                <td style={{ fontWeight: 650 }}>
                  {o.label.replace(/ for \d+ days/, '')}
                  {st(o.id).liquidations > 0 && <span className="small" style={{ color: 'var(--bad)' }}> · liquidated in {st(o.id).liquidations}</span>}
                </td>
                <td className="n">{usd(st(o.id).median)}</td>
                <td className="n">{usd(st(o.id).p05)}</td>
                <td className="n hide-sm">{usd(st(o.id).worst)}</td>
                <td className="n">{st(o.id).beatHold == null ? '—' : pct(st(o.id).beatHold, 0)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {(() => {
        const h = r.summary.hedge_sell_slow ?? r.summary.hedge
        if (!h) return null
        return (
          <p className="small">
            {r.collateralBudget
              ? h.cappedWindows
                ? `In ${h.cappedWindows} of ${h.windows} windows a ratio reset was cut down to stay within your ${usd(r.collateralBudget)} collateral cap.`
                : `No window needed more than your ${usd(r.collateralBudget)} collateral cap.`
              : `With no cap, the hedge needed up to ${usd(h.peakCollateral)} of collateral in the worst window.`}
          </p>
        )
      })()}
      <h3 style={{ marginTop: 22 }}>Latest window: net result by day</h3>
      <NetChart series={series} width={1080} />
      <details className="more">
        <summary>Day-by-day ledger: {LABEL[led.strategy].toLowerCase()}</summary>
        <div className="tbl">
          <table>
            <thead>
              <tr>
                <th>Day</th>
                <th className="n">{a.token.symbol}</th>
                <th className="n">Held</th>
                <th className="n hide-sm">Short</th>
                <th className="n hide-sm">USDC</th>
                <th className="n hide-sm">Short P&amp;L</th>
                <th className="n hide-sm">Margin</th>
                <th className="n hide-sm">Fees + carry</th>
                <th className="n">Net</th>
                <th className="hide-sm">Event</th>
              </tr>
            </thead>
            <tbody>
              {pick.map((d) => (
                <tr key={d.day}>
                  <td>
                    {d.day} {d.t && <span className="small">{date(d.t)}</span>}
                  </td>
                  <td className="n">{pct(d.price - 1)}</td>
                  <td className="n">{pct(d.inventory, 0)}</td>
                  <td className="n hide-sm">{usd(d.hedgeNotional)}</td>
                  <td className="n hide-sm">{usd(d.cash)}</td>
                  <td className="n hide-sm">{usd(d.hedgePnl)}</td>
                  <td className="n hide-sm">{d.margin > 0 ? usd(d.margin) : '—'}</td>
                  <td className="n hide-sm">{usd(d.fees + d.carry)}</td>
                  <td className="n" style={{ color: d.net < 0 ? 'var(--bad)' : 'var(--good)' }}>{usd(d.net)}</td>
                  <td className="small hide-sm">{d.event}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="small">
          Reconciles: final ledger net {usd(last.net, false)} = USDC {usd(last.cash, false)} + tokens still held + short P&amp;L {usd(last.hedgePnl, false)} − fees {usd(last.fees, false)} − carry {usd(last.carry, false)} − starting value. This is the same number as the strategy's result for this window ({usd(led.result, false)}).
        </p>
      </details>
      <p className="small">A replay is evidence, not a forecast. Windows overlap, so they are not independent.</p>
    </div>
  )
}

// ---------- paper protection sessions ----------
type Saved = { token: string; check: SessionCheck }
const KEY = 'unshortable.sessions.v1'
function loadSessions(): Saved[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || '[]')
    return Array.isArray(v) ? v.slice(0, 10) : []
  } catch {
    return []
  }
}
function saveSessions(list: Saved[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(list.slice(0, 10)))
  } catch {
    /* storage unavailable: sessions live for this visit only */
  }
}

function ProtectCard({ a, onStart, busy }: { a: Analysis; onStart: (startDaysAgo: number) => void; busy: boolean }) {
  const rec = a.options.find((o) => o.recommended)
  const [start, setStart] = useState(0)
  return (
    <div id="monitor" className="card section protect">
      <div>
        <h3>
          Protection session <Tag kind="paper" />
        </h3>
        <h2>Track this plan without trading</h2>
        <p className="sub">
          Starts a paper session for {rec ? <b>{rec.label.toLowerCase()}</b> : 'monitoring only (nothing passes your mandate)'}. Each check replays the plan on real daily closes since the start, re-tests the hedge with fresh CoinGecko data, and proposes the next step: a slice, a ratio reset, closing a hedge that broke, or adding collateral. Nothing is traded. Checks run when you open UNSHORTABLE or press Check now; nothing runs in the background.
        </p>
      </div>
      <div className="row" style={{ gap: 10 }}>
        <span className="lbl">Start</span>
        <Seg value={start} options={[0, 7, 14]} onChange={setStart} fmt={(d) => (d ? `${d} days ago` : 'today')} />
        <button className="btn accent" disabled={busy} onClick={() => onStart(start)}>
          {busy ? 'Starting…' : 'Start paper session'}
        </button>
      </div>
      {start > 0 && <p className="small">Backdated start is a counterfactual: the plan is chosen from price history up to that day (no look-ahead), but exit costs, volumes and venues are today's, because past order books are not available.</p>}
    </div>
  )
}

function SessionPanel({ saved, onUpdate, onRemove }: { saved: Saved; onUpdate: (s: Saved) => void; onRemove: () => void }) {
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const c = saved.check
  const s = c.session
  async function check() {
    setBusy(true)
    setErr('')
    try {
      onUpdate({ token: saved.token, check: await api.sessionCheck(saved.token) })
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'Check failed')
    } finally {
      setBusy(false)
    }
  }
  const vsHold = c.paper.net - c.paper.holdNet
  return (
    <div className="card section session">
      <div className="session-head">
        <div>
          <h3>
            Protection session · {s.symbol} <Tag kind="paper" />
          </h3>
          <h2>
            {s.plan.label} · day {c.elapsedDays} of {s.horizonDays}
          </h2>
          <p className="sub">
            {usd(s.valueUsd)} from {date(s.startDay)}
            {s.startDaysAgo ? ` (backdated ${s.startDaysAgo} days: historical prices, today's exit costs and venues)` : ''}. Last checked {new Date(c.checkedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}, on request; nothing runs in the background. Evidence <span className="hash">{s.evidence.slice(0, 12)}…</span>
          </p>
        </div>
        <div className="row" style={{ gap: 8 }}>
          <button className="btn" onClick={check} disabled={busy}>
            {busy ? 'Checking…' : 'Check now'}
          </button>
          <button className="btn ghost" onClick={onRemove}>
            End
          </button>
        </div>
      </div>
      {err && <div className="err">{err}</div>}
      {c.proposals[0] && (
        <div className={'next sev-' + c.proposals[0].severity}>
          <span className="k">Next action</span>
          <span>{c.proposals[0].text}</span>
        </div>
      )}
      <div className="stats">
        <div className="stat">
          <div className="k">Paper result</div>
          <div className="v" style={{ color: c.paper.net < 0 ? 'var(--bad)' : 'var(--good)' }}>{usd(c.paper.net)}</div>
          <div className="d">after costs, fees and carry</div>
        </div>
        <div className="stat">
          <div className="k">Holding would be</div>
          <div className="v">{usd(c.paper.holdNet)}</div>
          <div className="d">{vsHold >= 0 ? `plan ahead by ${usd(vsHold)}` : `plan behind by ${usd(-vsHold)}`}</div>
        </div>
        <div className="stat">
          <div className="k">Still held</div>
          <div className="v">{pct(c.paper.inventory, 0)}</div>
          <div className="d">{c.next ? `slice ${c.next.slice} of ${c.next.of} due` : c.status === 'complete' ? 'period complete' : s.plan.D && ['sell_slow', 'hedge_sell_slow', 'sell_now'].includes(s.plan.strategy) ? 'all sold' : 'no sales planned'}</div>
        </div>
        <div className="stat">
          <div className="k">Hedge now</div>
          <div className="v">{c.paper.hedgeNotional > 0 ? usd(c.paper.hedgeNotional) : c.paper.liquidated ? 'Liquidated' : 'None'}</div>
          <div className="d">{c.reassess ? `${c.reassess.decay.status} · ratio ${num(c.reassess.currentBeta)}` : 'no hedge in this plan'}</div>
        </div>
      </div>
      <div className="grid2" style={{ marginTop: 16 }}>
        <div>
          <h3>Other proposals</h3>
          <ul className="proposals">
            {c.proposals.length < 2 && <li className="sev-low">None</li>}
            {c.proposals.slice(1).map((p) => (
              <li key={p.text} className={'sev-' + p.severity}>
                {p.text}
              </li>
            ))}
          </ul>
          <h3 style={{ marginTop: 16 }}>Activity</h3>
          <ul className="events">
            {c.events.slice(-8).map((e, i) => (
              <li key={i}>
                <span className="small">{date(e.t)}</span> {e.text}
              </li>
            ))}
          </ul>
        </div>
        <div>{c.ledger.length > 1 ? <NetChart series={[{ label: 'Holding', values: c.holdPath, color: '#9a958a', dash: true }, { label: 'Plan', values: c.ledger.map((r) => r.net), color: 'var(--accent)', bold: true }]} days={s.horizonDays + 1} /> : <p className="muted">The first daily close since the start will appear here.</p>}</div>
      </div>
    </div>
  )
}

function downloadEvidence(a: Analysis) {
  const blob = new Blob([JSON.stringify(a.evidence)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const el = document.createElement('a')
  el.href = url
  el.download = a.evidence.inputs.simulation ? `SIMULATED-${a.mandate.allowSelling?'unlocked':'locked'}-${a.best?.decay.status}.json` : `unshortable-evidence-${a.token.symbol}-${new Date(a.generatedAt).toISOString().slice(0, 10)}.json`
  el.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
function VerifyEvidence() {
  const [v, setV] = useState<Verification | null>(null)
  const [err, setErr] = useState('')
  return (
    <span className="verify">
      <label className="btn ghost">
        Verify an evidence file
        <input
          type="file"
          accept="application/json,.json"
          hidden
          onChange={async (e) => {
            const f = e.target.files?.[0]
            e.target.value = ''
            if (!f) return
            setErr('')
            setV(null)
            try {
              setV(await api.verify(JSON.parse(await f.text())))
            } catch (x) {
              setErr(x instanceof ApiError ? x.message : 'Not a valid evidence file')
            }
          }}
        />
      </label>
      {v && (
        <span className={v.hashValid && v.reproduced && v.signerIsThisServer ? 'ok inline' : 'err inline'}>
          {v.hashValid ? 'Hash intact' : 'Hash does not match'}; {v.reproduced ? 'raw inputs reproduce every decision' : `decisions differ (${v.differences.slice(0, 3).join(', ')})`}; {!v.signed ? 'not signed' : v.signerIsThisServer ? 'signed by this server' : v.signatureValid ? 'signed by a different server key' : 'signature invalid'}.
        </span>
      )}
      {err && <span className="err inline">{err}</span>}
    </span>
  )
}

function Method({ a }: { a: Analysis }) {
  return (
    <div id="proof" className="card section method">
      <h3>Method and evidence</h3>
      <h2>How every number is made</h2>
      <details className="more">
        <summary>Show the method</summary>
        <ul>
          <li>
            {a.token.symbol} price history: {a.history.days} daily closes from its deepest pool,{' '}
            <a href={`https://www.geckoterminal.com/solana/pools/${a.history.pool.address}`} target="_blank" rel="noreferrer">
              {a.history.pool.name || short(a.history.pool.address)}
            </a>{' '}
            ({date(a.history.from)} to {date(a.history.to)}). Hedge instruments: CoinGecko daily prices at 00:00 UTC, matched day by day. Data older than 3 days is rejected; flat prices are refused rather than divided by zero.
          </li>
          <li>Hedge ratio = covariance ÷ variance of daily log returns, fitted on the previous {a.hedges.find((h) => !h.insufficient)?.walkForward.window ?? 60} days and reset every {a.params.rebalanceDays} days. Instruments are ranked on the older half of the walk-forward test and graded on the newer half. A ratio of zero or below means no short.</li>
          <li>Swing change = 1 − √(1 − variance removed), because dollar risk scales with volatility. A negative value means the hedge made swings bigger.</li>
          <li>All strategies use the same {a.params.horizonDays}-day horizon. Risk = 1.645 × daily volatility × √(variance-days) × value, with variance-days from the exact slice schedule (slice 1 now, then one per daily close). Crypto has fat tails, so real extremes can be worse.</li>
          <li>Sell slices are sized on the lower of 24h volume and a typical day (14-day median of the deepest pool, scaled to all pools), in exact integer token units.</li>
          <li>States: policy passed (every cost input known, whether observed live or supplied by you, and the mandate holds), conditional (a cost unknown or unconfirmed), rejected (a limit, a permitted-strategy rule or the evidence fails). Each strategy lists where its inputs came from. Only strategies that pass are recommended, dominate others, or get a sell approval. Funding income never counts when ranking.</li>
          <li>Carry is priced where the short would open. Jupiter Perps markets are confirmed live over Solana RPC and charge a borrow fee, which you enter (it cannot be negative). Other venues use CoinGecko funding, held conditional until its units are confirmed.</li>
          <li>Sales: the server signs a 15-minute approval for the verified selling strategy, bound to the token, the exact slice, your wallet and your cost limit. The order is rebuilt on a fresh quote and refused if it breaks the limit or allows proceeds below your floor; the transaction is parsed and your signature verified; settlement is read back from the chain.</li>
          <li>Not financial advice. UNSHORTABLE never holds funds or opens perp positions.</li>
        </ul>
      </details>
      <div className="actions" style={{ alignItems: 'center' }}>
        <button className="btn" onClick={() => downloadEvidence(a)}>
          Download evidence (JSON)
        </button>
        <VerifyEvidence />
        <span className="hash">sha256 {a.evidence.sha256.slice(0, 16)}…</span>
      </div>
      <p className="small">
        The evidence file holds every raw input (price series, quotes, venue data, mandate) and is signed by this server. Anyone can re-run it offline with <code>npm run verify-evidence</code> and get the same decisions. The hash and re-run prove the file is intact and reproducible; the signature shows which server fetched the data. Neither proves on its own what CoinGecko or Jupiter returned.
      </p>
      <p className="small">
        Endpoints: {a.sources.map((s) => <code key={s} style={{ marginRight: 6 }}>{s}</code>)}
      </p>
      <Attribution />
    </div>
  )
}

function Landing() {
  return (
    <div className="steps" id="guide">
      <div>
        <div className="n">1</div>
        <b>What selling really costs</b>
        <p>Request exit quotes at 10%, 25%, 50% and 100% of your position, against CoinGecko's market price.</p>
      </div>
      <div>
        <div className="n">2</div>
        <b>Does the hedge still work?</b>
        <p>We rank six candidates on earlier prices and test them on later days. A recent breakdown can rule out a hedge.</p>
      </div>
      <div>
        <div className="n">3</div>
        <b>Only what your mandate allows</b>
        <p>Compare holding, selling and hedging under the same rules. Follow a plan on paper and download the decision for review.</p>
      </div>
    </div>
  )
}

import scenarios from './examples.json'

function Stress({a}:{a:Analysis}){
  const simulated=useContext(Synthetic)
  const [drop,setDrop]=useState(20)
  const [move,setMove]=useState(-10)
  const t=a.ticket
  if(!t) return null
  const loss=a.position.valueUsd*drop/100
  const offset=-t.notionalUsd*move/100
  const blocked=a.options.find(o=>o.id==='hedge')?.state!=='verified'
  const liquidated=move/100>=t.liquidationMove
  return <section className="card section shock" id="shock">
    <div className="stressTools">
      <button className="chip" type="button" onClick={()=>{setDrop(20);setMove(-10)}}>Both fall</button>
      <button className="chip" type="button" onClick={()=>{setDrop(20);setMove(10)}}>{a.token.symbol} −20% / {t.symbol} +10%</button>
      {simulated && <button className="chip" type="button" onClick={()=>jump('scenario')}>Back to decision ↑</button>}
    </div>
    <h3>Stress test · hypothetical {blocked?' · hedge blocked by policy':''}</h3>
    <h2>What if {a.token.symbol} and {t.symbol} move apart?</h2>
    <p className="sub">Compare an unhedged position with a {usd(t.notionalUsd)} {t.symbol} short using {usd(t.collateralUsd)} collateral. Move either market independently.</p>
    <div className="pair">
      <label>{a.token.symbol} loss <b>{drop}%</b><input aria-label="Token loss" type="range" min="0" max="80" value={drop} onChange={e=>setDrop(+e.target.value)}/></label>
      <label>{t.symbol} return <b>{move>0?'+':''}{move}%</b><input aria-label="Proxy return" type="range" min="-60" max="100" value={move} onChange={e=>setMove(+e.target.value)}/></label>
    </div>
    <div className="pair" aria-live="polite"><div>Hold only<strong>{usd(-loss,false)}</strong></div><div>With short · gross<strong style={{color:liquidated||offset<0?'var(--bad)':'var(--good)'}}>{liquidated?'Liquidation threshold reached':usd(offset-loss,false)}</strong></div></div>
    <p>{liquidated?'Beyond the model’s margin limit. Combined outcome unavailable.':offset===0?'The short makes no difference before costs.':offset<0?'The short adds '+usd(-offset,false)+' to the loss.':'The short gains '+usd(offset,false)+' before costs.'}</p>
    <small>Single move at fixed size. Excludes fees, carry, slippage and intraday margin changes. This does not change your mandate.</small>
  </section>
}

// Use contemporaneous daily closes from the evidence packet. No smoothing or extrapolation.
function PairPlot({a,compact=false}:{a:Analysis;compact?:boolean}){
  const [inspect,select]=useState<number|null>(null)
  const uid=useId().replace(/[^a-zA-Z0-9_-]/g,'')
  const synthetic=useContext(Synthetic)
  const symbol=a.best?.symbol
  if(!symbol) return null
  type Rows=[number,number][]
  const source=a.evidence.inputs.series as {token:Rows;hedges:Record<string,Rows>}
  const quotes=new Map(source.hedges[symbol]??[])
  const matched=source.token.filter(([t,v])=>v>0 && (quotes.get(t)??0)>0).slice(-31)
  if(matched.length<3) return null
  const [start,base]=matched[0], end=matched[matched.length-1][0]
  const points=matched.map(([t,v])=>[(t-start)/(end-start)*440,v/base*100,quotes.get(t)!/quotes.get(start)!*100])
  const vals=points.flatMap(p=>p.slice(1))
  const low=Math.floor(Math.min(...vals,synthetic?60:100)/5)*5, high=Math.ceil(Math.max(...vals,synthetic?120:100)/5)*5
  const y=(v:number)=>128-118*(v-low)/Math.max(1,high-low)
  const idx=Math.min(inspect??points.length-1,points.length-1)
  const point=points[idx]
  const when=synthetic?'Day '+Math.round((matched[idx][0]-start)/86400):date(matched[idx][0])
  const describe=when+', '+a.token.symbol+' '+num(point[1],1)+', '+symbol+' '+num(point[2],1)
  const choose=(el:SVGSVGElement,x:number)=>{
    const matrix=el.getScreenCTM()
    if(!matrix)return
    const at=Math.min(440,Math.max(0,(x-matrix.e)/matrix.a))
    select(points.reduce((best,p,i)=>Math.abs(p[0]-at)<Math.abs(points[best][0]-at)?i:best,0))
  }
  return <div className={'plot'+(compact?' compactPlot':'')}>
    {!compact&&<div className="plotHead">Indexed closes · {Math.round((end-start)/86400)} days</div>}
    <svg viewBox="0 0 492 154" role="slider" aria-label={'Inspect indexed closes for '+a.token.symbol+' and '+symbol} tabIndex={0}
      aria-valuemin={0} aria-valuenow={idx} aria-valuemax={points.length-1} aria-valuetext={describe}
      onPointerDown={e=>choose(e.currentTarget,e.clientX)}
      onPointerMove={e=>{if(e.pointerType==='mouse'||e.buttons)choose(e.currentTarget,e.clientX)}}
      onPointerLeave={e=>{if(e.pointerType==='mouse')select(null)}} onBlur={()=>select(null)}
      onKeyDown={e=>{
        if(['ArrowLeft','ArrowRight','Home','End','ArrowUp','ArrowDown'].includes(e.key)){
          e.preventDefault()
          select(e.key==='Home'?0:e.key==='End'?points.length-1:Math.max(0,Math.min(points.length-1,idx+(['ArrowLeft','ArrowDown'].includes(e.key)?-1:1))))
        }
      }}>
      <defs><linearGradient id={'fill'+uid} x2="0%" y2="100%"><stop stopColor="var(--tokenLine)" stopOpacity=".2"/><stop offset="1" stopColor="var(--tokenLine)" stopOpacity="0"/></linearGradient></defs>
      {synthetic&&<rect x={440*16/30} y="3" width={440*14/30} height="132" fill="currentColor" opacity=".045"/>}
      {[high,100,low].filter((n,i,all)=>all.indexOf(n)===i).map(n=><g key={n}>
        <path d={'M0 '+y(n)+' H440'} stroke="currentColor" opacity=".26" strokeDasharray="4 5"/>
        <text x="450" y={y(n)+4} fill="currentColor" fontSize="14">{n}</text></g>)}
      <path d={'M0 133 '+points.map(p=>'L'+p[0]+' '+y(p[1])).join(' ')+' L440 133Z'} fill={'url(#fill'+uid+')'}/>
      <path d={'M'+point[0]+' 3V133'} stroke="currentColor" opacity=".5" strokeDasharray="2 3"/>
      {[2,1].map(i=><g key={i} stroke={i===1?'var(--tokenLine)':'var(--proxyLine)'}>
        <polyline fill="none" strokeWidth="2.7" strokeLinejoin="round" points={points.map(p=>p[0]+','+y(p[i])).join(' ')}/>
        <circle cx={point[0]} cy={y(point[i])} r="5" fill="var(--dotFill,#fff)" strokeWidth="3"/></g>)}
      <text x="0" y="151" fill="currentColor" fontSize="14">Start = 100</text>
      <text x="440" y="151" fill="currentColor" fontSize="14" textAnchor="end">{synthetic?'Final 14 days':date(end)}</text>
    </svg>
    <div className="legendPair"><b>{a.token.symbol} {num(point[1],1)}</b><b>{symbol} {num(point[2],1)}</b><span>{when}</span></div>
    {!compact&&<div className="plotSource">{synthetic?'Simulated daily closes · same starting value':<Attribution/>}</div>}
  </div>
}

function Preview(){
  const [broken,change]=useState(false)
  const a=scenarios[broken?3:2] as unknown as Analysis
  const pass=a.options.find(o=>o.id==='hedge')?.state==='verified'
  return <Synthetic.Provider value={true}>
    <aside aria-label="Interactive hedge example" className={'preview'+(pass?'':' off')}>
      <div className="previewHead"><span>Simulated · $100k TST</span><span>30 days</span></div>
      <div className="insight" aria-live="polite"><strong>{pass?'SOL hedge passes':'SOL hedge rejected'}</strong><span>{pct(a.best?.varianceRemoved)} variance removed</span></div>
      <PairPlot a={a} compact key={String(broken)}/>
      <div className="twoWay" role="group" aria-label="Simulated market relationship">
        <button aria-pressed={!broken} onClick={()=>change(false)}>Tracks SOL</button>
        <button aria-pressed={broken} onClick={()=>change(true)}>Link breaks</button>
      </div>
    </aside>
  </Synthetic.Provider>
}

function jump(id:string){
  const to=document.getElementById(id)
  if(!to)return
  to.tabIndex=-1
  to.focus({preventScroll:true})
  to.scrollIntoView({behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth',block:'start'})
}

function DeskNav(){
  const [active,setActive]=useState('summary')
  useEffect(()=>{
    const regions=['summary','strategies','monitor','exitcurve','proof'].map(id=>document.getElementById(id)).filter((e):e is HTMLElement=>!!e)
    const update=()=>{
      const bottom=window.scrollY+window.innerHeight>=document.documentElement.scrollHeight-2
      const next=bottom?'proof':regions.filter(e=>e.getBoundingClientRect().top<=115).at(-1)?.id
      setActive(next??'summary')
    }
    update()
    window.addEventListener('scroll',update,{passive:true})
    return ()=>window.removeEventListener('scroll',update)
  },[])
  return <nav className="jumpbar" aria-label="Report sections">
    {Object.entries({position:'Edit position',summary:'Verdict',strategies:'Strategies',monitor:'Paper session',exitcurve:'Exit curve',proof:'Evidence'}).map(([key,text])=>
      <button key={key} aria-current={key===active?'location':undefined} onClick={()=>jump(key)}>{text}</button>)}
  </nav>
}

function Brief({a}:{a:Analysis}){
  const source=useContext(QuoteSource)
  const synthetic=useContext(Synthetic)
  const selected=a.options.find(o=>o.recommended)
  return <article className="brief">
    <header>UNSHORTABLE / TREASURY DECISION &nbsp; · &nbsp; {synthetic?'SYNTHETIC · NO ORDERS':'MARKET SNAPSHOT · ANALYSIS ONLY'}</header>
    <h1>{usd(a.position.valueUsd,false)} of {a.token.symbol}</h1>
    <p>{new Date(a.generatedAt).toISOString()} · {a.params.horizonDays} days · {a.mandate.allowSelling?'Sales permitted':'Sales locked'} · Maximum exit cost {pct(a.mandate.maxExitSlippage)}</p>
    <h2>{selected?.label??'No active protection qualifies'}</h2>
    <p>{a.best?.decay.note??'No eligible proxy.'} {a.ticket && <>A {a.ticket.symbol} short of {usd(a.ticket.notionalUsd,false)} requires {usd(a.ticket.collateralUsd,false)} of separate collateral.</>}</p>
    <p>Policy minimum {pct(a.mandate.minEffectiveness)} variance removed. Held-out result {pct(a.best?.varianceRemoved)}. Trading fee {a.params.feeBps} bps. Participation {pct(a.params.participation)}. Annual borrow assumption {a.mandate.carryPctYear==null?'not supplied':a.mandate.carryPctYear+'%'}.</p>
    <table><thead><tr><th>Strategy</th><th>Policy</th><th>Est. cost</th><th>95% downside</th></tr></thead><tbody>
      {a.options.map(o=><tr key={o.id}><td>{o.label}</td><td>{o.baseline?'Baseline':o.recommended?'Selected':o.state}</td><td>{o.state==='conditional'?'Incomplete':usd(o.costUsd,false)}</td><td>{usd(o.riskUsd,false)}</td></tr>)}
    </tbody></table>
    {a.options.filter(o=>!o.baseline && o.reasons.length).map(o=><p key={o.id}><b>{LABEL[o.id]}</b> · {o.reasons[0]}</p>)}
    <p>One-sided normal estimate. Losses can be larger. Quotes, collateral requirements and hedge relationships can change. This record excludes interactive stress-slider changes.</p>
    <footer>{synthetic?'Synthetic inputs · unsigned fixture':<span><Attribution/> · {source} · Solana RPC<br/>Pool {a.history.pool.address}</span>}<br/>Decision SHA-256 · {a.evidence.sha256}</footer>
  </article>
}

function Lab({close}:{close:()=>void}){
  const [locked,lock]=useState(true)
  const [broken,breakLink]=useState(false)
  const a=scenarios[Number(locked)*2+Number(broken)] as unknown as Analysis
  const rec=a.options.find(o=>o.recommended)
  const hold=a.options.find(o=>o.id==='hold')!
  const plan=rec??hold
  const reduction=hold.riskUsd-plan.riskUsd
  const next= !broken ? 'Break the SOL link' : locked ? 'Allow gradual selling' : 'Reset simulation'
  function advance(){
    if(!broken) breakLink(true)
    else if(locked) lock(false)
    else { lock(true); breakLink(false) }
    if(window.innerWidth<760) jump('decision')
  }
  return <Synthetic.Provider value={true}><main className="lab">
    <div className="labbar"><b>SYNTHETIC DEMO · NO ORDERS</b><button className="btn ghost sm" onClick={close}>Exit demo</button></div>
    <div className="scene" id="scenario">
      <div className="sceneHeading"><div className="eyebrow">Treasury simulation / 30 days</div>
        <div className="stage" role="group" aria-label="Guided scenarios">
          {['Hedge','Break','Sell'].map((label,i)=><button key={label} aria-pressed={i===(locked?broken?1:0:broken?2:-1)} onClick={()=>{lock(i!==2);breakLink(i!==0)}}>{i+1} {label}</button>)}
        </div>
      </div>
      <h1>Protect $100,000 of TST</h1>
      <p>A full sale costs $25,000 against an $8,000 limit. What happens if SOL stops tracking TST?</p>
      <div className="switches">{[[locked,lock,['Selling allowed','Tokens locked']],[broken,breakLink,['Tracks SOL','Link breaks']]].map(([v,set,labels],i)=><div key={i}>{(labels as string[]).map((x,j)=><button key={x} aria-pressed={v===!!j} onClick={()=> (set as (v:boolean)=>void)(!!j)}>{x}</button>)}</div>)}</div>
      <div id="decision" className={'readout'+(!rec?' blocked':'')} aria-live="polite">
        <div><small>{!rec?'BLOCKED BY POLICY':'SELECTED PLAN'}</small><strong>{rec?.label??'No protection passes'}</strong>{rec?'Estimated cost '+usd(rec.costUsd,false):'Sales locked and proxy rejected'}</div>
        <div><small>HELD-OUT VARIANCE REMOVED</small><strong className={broken?'failed':''}>{pct(a.best?.varianceRemoved)}</strong>25% minimum · {a.best?.decay.status}</div>
      </div>
      <div className="resultGrid"><div className="impact" aria-live="polite">
        <small>30-DAY DOWNSIDE · 95% MODEL ESTIMATE</small>
        {[[hold,'Hold'],[plan,rec?LABEL[plan.id]:'No change']].map(([item,label],i)=>{
          const o=item as Option
          return <div key={i} className="impactline"><span>{String(label)}</span><div><i style={{width:pct(o.riskUsd/hold.riskUsd)}} /></div><b>{usd(o.riskUsd,false)}</b></div>
        })}
        <p>{rec?<><b>{usd(reduction,false)} less modeled downside.</b> {rec.id==='hedge'?'Requires '+usd(a.ticket?.collateralUsd,false)+' in separate collateral.':'The staged sale depends on future liquidity.'}</>:<b>No qualifying protection. Exposure remains with the treasury.</b>} This estimate is not a loss cap.</p>
      </div>
      <PairPlot a={a}/></div>
      <p>{a.best?.decay.note}.</p>
      <div className="labactions"><button className="btn" onClick={advance}>{next} →</button><button className="btn sm" onClick={()=>jump('shock')}>Stress test ↓</button><button className="btn sm" onClick={()=>downloadEvidence(a)}>Download simulated evidence</button><button className="btn sm" onClick={()=>window.print()}>Print brief</button></div>
    </div>
    <div className="card section"><h3>Decision record · simulated inputs</h3><h2>Which plans pass?</h2>
    <p className="sub">Assumed annual borrowing rate 12% · 6 bps per trade · 10% daily volume participation. Ranked by modeled risk removed per dollar of cost. The unsigned demo file contains the simulated inputs and decisions for offline reproduction.</p>
    {a.options.map(o=><div className="decision" key={o.id}><b>{o.label}</b><span className={'badge b-'+o.state}>{o.baseline?'Baseline':o.recommended?'Selected':o.state}</span><small>{o.reasons.join(' · ')||'Modeled 95% downside '+usd(o.riskUsd)+' · cost '+usd(o.costUsd)}</small></div>)}</div>
    <details className="card section validation"><summary>How often does the monitor miss a reversal?</summary>
      <h2>187 of 200 reversals rejected</h2><p>In 200 seeded markets the token reversed its relationship with SOL for the last 14 days. A hedge still passed in 13. The monitor can lag a change.</p>
      <p>In a separate test across 1,000 reversal paths, the median time to flag a break was 10 days. These are synthetic tests, not real-world performance.</p></details>
    <Stress a={a}/><DecayCard a={a}/><ReplayCard a={a}/>
    <Brief a={a}/>
  </main></Synthetic.Provider>
}

export default function App() {
  const [demo,setDemo]=useState(location.hash==='#demo')
  const [source,setSource]=useState('Market')
  const [execution,setExecution]=useState(false)
  const [configured,setConfigured]=useState<boolean|null>(location.protocol==='file:'?false:null)
  const [liveOn,setLiveOn]=useState(false)
  const [focus,setFocus]=useState<string|null>(null)
  useEffect(()=>{if(location.protocol!=='file:') fetch('/api/config',{signal: AbortSignal.timeout?.(15000)}).then(r=>r.ok?r.json():null).then(c=>{setSource(c?.swap?.provider==='orca'?'Orca '+(c.swap.network==='devnet'?'devnet':'mainnet'):c?.swap?.provider==='jupiter'?'Jupiter':'Market');setConfigured(c?.marketConfigured===true);setExecution(c?.liveExecution===true);setLiveOn(c?.liveConfigured===true)}).catch(()=>setConfigured(false))},[])
  useEffect(()=>{const sync=()=>{setDemo(location.hash==='#demo');window.scrollTo(0,0)}
    window.addEventListener('hashchange',sync)
    return ()=>window.removeEventListener('hashchange',sync)},[])
  const [ask, setAsk] = useState<Ask>(DEFAULT)
  const [conn, setConn] = useState<Conn>(null)
  const [holdings, setHoldings] = useState<Holding[] | null>(null)
  const [res, setRes] = useState<Analysis | null>(null)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const [sel, setSel] = useState('')
  const [sessions, setSessions] = useState<Saved[]>(()=>location.protocol==='file:'?[]:loadSessions())
  const [startBusy, setStartBusy] = useState(false)
  const resultsRef = useRef<HTMLDivElement>(null)
  const liveMint = res?.token.mint ?? (ask.mint || focus || EXAMPLES[0].mint)
  const live = useLive(liveMint, liveOn && !demo)
  const sessionsRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    setHoldings(null)
    let active=true
    if (conn) api.holdings(conn.account.address).then((r) => active && setHoldings(r.holdings), () => active && setHoldings([]))
    return ()=>{active=false}
  }, [conn])
  // Follow account switches in the wallet; drop the connection if the wallet disconnects.
  useEffect(() => {
    if (!conn) return
    return onAccountChange(conn.wallet, (acc) => {
      if (!acc) setConn(null)
      else if (acc.address !== conn.account.address) setConn({ wallet: conn.wallet, account: acc })
    })
  }, [conn])
  useEffect(() => {if(location.protocol!=='file:')saveSessions(sessions)}, [sessions])
  // A confirmation covers exactly the mandate it was given for: any change to a limit, the position or the text clears it.
  const mandateKey = JSON.stringify([ask.mint, ask.amount, ask.mode, ask.horizonDays, ask.maxExitSlippagePct, ask.maxCollateralUsd, ask.minEffectivenessPct, ask.carryPctYear, ask.maxTotalCostUsd, ask.maxLeverage, ask.allowSelling, ask.allowHedging, ask.mandateText, ask.participation, ask.feeBps, ask.lookbackDays])
  const lastKey = useRef(mandateKey)
  useEffect(() => {
    if (lastKey.current !== mandateKey) {
      lastKey.current = mandateKey
      if (ask.mandateConfirmed) setAsk((x) => ({ ...x, mandateConfirmed: false }))
    }
  }, [mandateKey, ask.mandateConfirmed])
  // Saved sessions older than 6 hours are re-checked when the app opens (on request, not in the background).
  useEffect(() => {
    if(location.protocol==='file:')return
    for (const x of loadSessions())
      if (Date.now() - x.check.checkedAt > 6 * 3600000)
        api.sessionCheck(x.token).then(
          (check) => setSessions((l) => l.map((y) => (y.check.id === check.id ? { token: x.token, check } : y))),
          () => {},
        )
  }, [])

  const generation=useRef(0)
  const quick=useRef(false)
  function quickRun(){
    quick.current=true
    setAsk({...DEFAULT,mint:EXAMPLES[0].mint,label:EXAMPLES[0].symbol,amount:'25000'})
  }
  useEffect(()=>{generation.current++; setRes(null);setErr('')},[mandateKey,ask.mandateConfirmed,conn?.account.address])
  useEffect(()=>{
    if(quick.current){quick.current=false; void run()}
  },[ask])
  const body = () => ({
    mint: ask.mint,
    ...(ask.mode === 'usd' ? { usd: Number(ask.amount) } : { amount: ask.amount }),
    horizonDays: ask.horizonDays,
    lookbackDays: ask.lookbackDays,
    participation: ask.participation,
    feeBps: ask.feeBps,
    carryPctYear: ask.carryPctYear === '' ? undefined : Number(ask.carryPctYear),
    maxExitSlippagePct: ask.maxExitSlippagePct === '' ? undefined : Number(ask.maxExitSlippagePct),
    maxCollateralUsd: ask.maxCollateralUsd === '' ? undefined : Number(ask.maxCollateralUsd),
    minEffectivenessPct: ask.minEffectivenessPct === '' ? undefined : Number(ask.minEffectivenessPct),
    maxTotalCostUsd: ask.maxTotalCostUsd === '' ? undefined : Number(ask.maxTotalCostUsd),
    maxLeverage: ask.maxLeverage === '' ? undefined : Number(ask.maxLeverage),
    allowSelling: ask.allowSelling,
    allowHedging: ask.allowHedging,
    ...(ask.mandateText.trim() ? { mandateText: ask.mandateText.trim() } : {}),
    mandateConfirmed: ask.mandateConfirmed,
    wallet: conn?.account.address,
  })
  async function run(extra: Record<string, unknown> = {}) {
    const id=generation.current
    setBusy(true)
    setErr('')
    try {
      setRes(null)
      const r = await api.analyze({ ...body(), ...extra })
      if (id!==generation.current) return
      setRes(r)
      setSel(r.best?.symbol ?? r.hedges.find((h) => !h.insufficient)?.symbol ?? '')
      requestAnimationFrame(()=>{if(resultsRef.current)jump('summary')})
    } catch (e) {
      if (id===generation.current) setErr(e instanceof ApiError ? e.message : 'Something went wrong')
    } finally {
      setBusy(false)
    }
  }
  async function startSession(startDaysAgo: number) {
    setStartBusy(true)
    setErr('')
    try {
      const r = await api.sessionCreate({ ...body(), startDaysAgo })
      setSessions((l) => [{ token: r.token, check: r.check }, ...l.filter((x) => x.check.id !== r.check.id)].slice(0, 10))
      requestAnimationFrame(()=>{if(sessionsRef.current)jump('sessions')})
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'Could not start the session')
    } finally {
      setStartBusy(false)
    }
  }
  const holding = useMemo(() => holdings?.find((h) => h.mint === res?.token.mint) ?? null, [holdings, res])

  return (
    <QuoteSource.Provider value={source}>
      <div className="wrap">
        <header className="top">
          <a className="brand" href="#" aria-label="UNSHORTABLE home">
            <img className="mark" src="/logo.png" alt="UNSHORTABLE logo" />
            <span className="word">UNSHORTABLE</span>
          </a>
          {!demo && <div className="topActions">
            {sessions.length>0 && <button className="navBtn" onClick={()=>jump('sessions')}>Sessions ({sessions.length})</button>}
            <Attribution/>
            {configured&&<span className={'mode'+(execution?' real':'')}>{execution?'Live orders enabled':'Paper mode'}</span>}
            {configured && <WalletButton conn={conn} setConn={setConn} />}
          </div>}
        </header>
        {demo?<Lab close={()=>location.hash=''}/>:<>
        <section className="hero">
          <div className="pitch">
            <div className="eyebrow">Solana treasury risk desk</div>
            <h1>Too big to sell.<br/><em>Too small to short.</em></h1>
            <p className="lede">Price your exit{source!=='Market'?' on '+source:''}. Test six hedges against CoinGecko history and see when a hedge adds risk.</p>
            <div className="calls">
              {configured && !conn && ask===DEFAULT && <button className="btn accent fast" disabled={busy} onClick={quickRun}>Analyze $25k POPCAT</button>}
              {configured && (conn || ask!==DEFAULT) && <button className="btn accent" onClick={()=>jump('position')}>Edit position ↓</button>}
              <button className={'btn '+(configured?'ghost':'accent')} onClick={()=>location.hash='demo'}>Try the $100k simulation</button>
            </div>
            <div className="hint"><span>{configured&&!execution&&<span className="smallMode">Paper mode · </span>}No wallet needed.</span>{configured&&<button className="skip" onClick={()=>jump('position')}>Use my own token ↓</button>}</div>
          </div>
          <Preview/>
        </section>
        {liveOn && <LiveTicker live={live} active={liveMint} onPick={(m)=>{setFocus(m);if(ask.mint||res)setAsk(DEFAULT)}} />}
        <div ref={sessionsRef} id="sessions">
          {sessions.map((x) => (
            <SessionPanel
              key={x.check.id}
              saved={x}
              onUpdate={(n) => setSessions((l) => l.map((y) => (y.check.id === n.check.id ? n : y)))}
              onRemove={() => setSessions((l) => l.filter((y) => y.check.id !== x.check.id))}
            />
          ))}
        </div>
        {configured===null?<div className="notice">Checking market connections…</div>:configured?<AskCard ask={ask} setAsk={setAsk} holdings={holdings} onRun={() => run()} busy={busy} />:<div className="offline" role="status">Market analysis is offline. You can still explore all four simulation outcomes without a wallet.</div>}
        {liveOn && <LiveMarket live={live} mint={liveMint} positionUsd={res?.token.mint === liveMint ? res.position.valueUsd : null} refPrice={res?.token.mint === liveMint ? res.token.priceUsd : null} />}
        {err && <div className="err section" role="alert" ref={el=>{if(el&&!el.dataset.seen){el.dataset.seen='1';el.scrollIntoView({block:'nearest'})}}}>{err} <button className="btn ghost sm" onClick={()=>jump('position')}>Check inputs</button> <button className="btn sm" onClick={()=>location.hash='demo'}>Open simulation</button></div>}
        {busy && (
          <div className="loading" role="status" ref={el=>el?.scrollIntoView({block:'nearest'})}>
            <span className="spin" /> Pricing the exit, testing six hedges walk-forward on {ask.lookbackDays} days, replaying past windows…
          </div>
        )}
        {!res && !busy && <Landing />}
        {res && (
          <div ref={resultsRef} className="report" id="summary">
            <DeskNav/>
            <Verdict a={res} />
            {res.exit.curve.some(q=>q.error)&&<div className="notice" role="status">
              <b>{source} · Incomplete pricing. </b>{res.exit.curve.find(q=>q.error)?.message}
              {' '}<button className="btn ghost sm" onClick={()=>jump('exitcurve')}>Review quotes</button>
            </div>}
            <section className="card resultGrid provenance">
              <div><h3>Decision inputs · {new Date(res.generatedAt).toISOString().slice(11,16)} UTC</h3>
              <h2>{res.history.days} days of {res.token.symbol} history</h2>
              <p><Attribution/> · {res.history.pool.name || short(res.history.pool.address)} · {date(res.history.from)} – {date(res.history.to)}</p>
              <p>{res.exit.curve.filter(q=>q.outUsd!=null&&!q.error).length} of {res.exit.curve.length} {source} quotes available. {res.ticket?.execution?.confirmedBy??'No venue confirmed for this ticket.'}</p>
              <button className="btn sm" onClick={()=>window.print()}>Print brief</button>{' '}
              <button className="btn sm ghost" onClick={()=>jump('proof')}>Review evidence</button></div>
              <PairPlot a={res}/>
            </section>
            <OptionsCard a={res} />
            <Stress a={res} />
            <ProtectCard a={res} onStart={startSession} busy={startBusy} />
            <div className="grid2 section">
              <HedgeTicket key={'t' + res.generatedAt} a={res} />
              <SellTicket key={res.generatedAt} a={res} conn={conn} holding={holding} onRerun={run} busy={busy} />
            </div>
            <DecayCard a={res} />
            <HedgeFinder a={res} sel={sel} setSel={setSel} />
            <ReplayCard a={res} />
            <ExitDetails a={res} refresh={()=>void run()} busy={busy} />
            <Method a={res} /><Brief a={res}/>
          </div>
        )}
        </>}
        <footer>
          <span>UNSHORTABLE · non-custodial · not financial advice</span>
          <Attribution />
        </footer>
      </div>
    </QuoteSource.Provider>
  )
}
