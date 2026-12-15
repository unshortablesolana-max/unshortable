export function usd(n: number | null | undefined, compact = true) {
  if (n == null || !Number.isFinite(n)) return '—'
  if (n === 0) return '$0'
  const a = Math.abs(n),
    sign = n < 0 ? '−' : ''
  if (compact && a >= 1e9) return `${sign}$${(a / 1e9).toFixed(2)}B`
  if (compact && a >= 1e6) return `${sign}$${(a / 1e6).toFixed(2)}M`
  if (compact && a >= 1e4) return `${sign}$${(a / 1e3).toFixed(1)}k`
  return `${sign}$${a.toLocaleString('en-US', { maximumFractionDigits: a < 10 ? 2 : 0, minimumFractionDigits: a < 10 ? 2 : 0 })}`
}
export function pct(n: number | null | undefined, d = 1) {
  if (n == null || !Number.isFinite(n)) return '—'
  return `${(n * 100).toFixed(d)}%`
}
export function price(n: number | null | undefined) {
  if (n == null || !Number.isFinite(n)) return '—'
  if (n >= 1000) return '$' + n.toLocaleString('en-US', { maximumFractionDigits: 0 })
  if (n >= 1) return '$' + n.toFixed(2)
  return '$' + n.toPrecision(3)
}
export function qty(n: number) {
  if (n >= 1e9) return (n / 1e9).toFixed(2) + 'B'
  if (n >= 1e6) return (n / 1e6).toFixed(2) + 'M'
  if (n >= 1e3) return (n / 1e3).toFixed(1) + 'k'
  return n.toLocaleString('en-US', { maximumFractionDigits: 4 })
}
export const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`
export const date = (sec: number) => new Date(sec * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
export const num = (n: number | null | undefined, d = 2) => (n == null || !Number.isFinite(n) ? '—' : n.toFixed(d))
