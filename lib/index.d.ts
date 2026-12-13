// Types for TypeScript hosts. The library itself is plain ES modules: no build step needed to use it.

export type Timeframe = '1min' | '5min' | '15min' | '1h' | '4h' | '1day'
/** t = start of the period, Unix seconds UTC. */
export interface Bar { t: number; o: number; h: number; l: number; c: number }
/** t = time of the trade, Unix seconds (fractions allowed). */
export interface Tick { price: number; t: number }
export type TickResult = 'append' | 'update' | 'insert' | 'late' | 'duplicate' | 'invalid'
export type FeedState = 'idle' | 'connecting' | 'live' | 'reconnecting' | 'offline'

export interface Studies { ema?: number | 0; bbands?: boolean; rsi?: boolean; moves?: boolean; gaps?: boolean }

export interface ChartOptions {
  symbol?: string
  colors?: 'cause' | 'direction'
  timeframe?: Timeframe
  studies?: Studies
  theme?: Partial<Record<string, string>>
  /** Called for older pages (before = first loaded t) and for timeframe switches (no before). */
  loadHistory?: (q: { timeframe: Timeframe; before?: number; limit: number }) => Promise<Bar[]>
}

export interface ViewDescription {
  timeframe: Timeframe; from: number; to: number; bars: number
  open: number; close: number; high: number; low: number; changePct: number
  gaps: { from: number; to: number; missing: number }[]
  since: { t: number; kind: 'pin' | 'seen' | 'edge'; pinned: boolean; total: number; market: number | null; own: number | null; cause: 'market' | 'own' | 'both' | null }
  market: { beta: number | null; fit: number | null; samples: number; definition: string }
  moves: { from: number; to: number; pct: number; market: number | null; own: number | null; cause: 'market' | 'own' | 'both' | null; open: boolean }[]
  rsi?: number | null; ema?: number | null; feed: FeedState
}

export interface Chart {
  setHistory(bars: Bar[]): Chart
  merge(bars: Bar[]): Chart
  push(tick: Tick): TickResult
  setTimeframe(tf: Timeframe): Promise<void>
  setStudies(s: Studies): Chart
  setReference(bars: Bar[]): Chart
  setSeen(t: number | null): Chart
  setColors(mode: 'cause' | 'direction'): Chart
  setTheme(theme: Partial<Record<string, string>>): Chart
  setStatus(state: FeedState, note?: string): Chart
  resize(width?: number, height?: number): void
  goLive(): void
  zoom(factor: number): void
  pan(dx: number): void
  describe(): ViewDescription
  on(event: 'view', fn: (d: ViewDescription) => void): () => void
  on(event: 'crosshair', fn: (bar: Bar | undefined) => void): () => void
  on(event: 'pin', fn: (t: number | null) => void): () => void
  on(event: 'error', fn: (e: unknown) => void): () => void
  readonly timeframe: Timeframe
  readonly destroyed: boolean
  destroy(): void
}

export function createChart(container: HTMLElement, options?: ChartOptions): Chart
export const TIMEFRAMES: Record<Timeframe, number>
