// Types for TypeScript hosts. The library itself is plain ES modules: no build step needed to use it.

export type Timeframe = '1min' | '5min' | '15min' | '1h' | '4h' | '1day'
/** t = start of the period, Unix seconds UTC. */
export interface Bar { t: number; o: number; h: number; l: number; c: number }
/** t = time of the trade, Unix seconds (fractions allowed). */
export interface Tick { price: number; t: number }
export type TickResult = 'append' | 'update' | 'insert' | 'late' | 'duplicate' | 'invalid'
export type FeedState = 'idle' | 'connecting' | 'live' | 'reconnecting' | 'offline'

/** Layers drawn on the chart. ema: period, 0 = off. */
export interface Studies { ema?: number | 0; bbands?: boolean; rsi?: boolean; moves?: boolean; gaps?: boolean; market?: boolean; changes?: boolean; navigator?: boolean }

export interface Line { id: number; price: number; kind: 'line' | 'alert'; fired: boolean }

export interface ChartOptions {
  /** e.g. 'BTC/USD'; used in labels such as "BTC alone". */
  symbol?: string
  /** First legend line, e.g. 'Bitcoin / US Dollar'. Defaults to symbol. */
  title?: string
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
  /** Smallest move shown at this zoom, in percent (moves follow zoom). */
  moveSizePct: number | null
  moves: { from: number; to: number; pct: number; market: number | null; own: number | null; cause: 'market' | 'own' | 'both' | null; open: boolean }[]
  changes: { t: number; sure: 'likely' | 'possible'; probability: number; what: string }[]
  rsi?: number | null; ema?: number | null
  /** 'delayed' when the last tick is older than expected. */
  feed: FeedState | 'delayed'
  lastTickAgeS: number | null
  lines: Line[]
}

export interface Chart {
  setHistory(bars: Bar[]): Chart
  /** fresh: the page is newer than the last tick (backfill after a reconnect), so it also corrects the live bar. */
  merge(bars: Bar[], opts?: { fresh?: boolean }): Chart
  push(tick: Tick): TickResult
  setTimeframe(tf: Timeframe): Promise<void>
  setStudies(s: Studies): Chart
  setReference(bars: Bar[]): Chart
  setSeen(t: number | null): Chart
  setColors(mode: 'cause' | 'direction'): Chart
  setTheme(theme: Partial<Record<string, string>>): Chart
  setStatus(state: FeedState, note?: string): Chart
  resize(width?: number, height?: number): void
  /** Show the last `seconds` (3600 = 1H ...), picking the finest timeframe with readable candles. */
  showRange(seconds: number): Promise<void>
  /** Replay: hide everything after a moment, reveal it bar by bar. Live ticks keep landing underneath. */
  readonly replay: {
    /** t: unix seconds to start from; default = the bar in the middle of the screen. */
    start(t?: number): void
    /** Reveals n bars; false once caught up with live. */
    step(n?: number): boolean
    play(barsPerSecond?: number): void
    pause(): void
    /** Back to the live series, nothing lost. */
    stop(): void
    readonly active: boolean
    readonly playing: boolean
  }
  /** A horizontal line or a price alert; returns its id. Alerts fire once, on the first live tick that crosses them. */
  addLine(price: number, kind?: 'line' | 'alert'): number | null
  removeLine(id: number): boolean
  readonly lines: Line[]
  /** 'line': the next tap on the plot places a line. */
  setTool(tool: 'line' | null): Chart
  readonly tool: 'line' | null
  goLive(): void
  zoom(factor: number): void
  pan(dx: number): void
  describe(): ViewDescription
  on(event: 'view', fn: (d: ViewDescription) => void): () => void
  on(event: 'crosshair', fn: (bar: Bar | undefined) => void): () => void
  on(event: 'pin', fn: (t: number | null) => void): () => void
  on(event: 'error', fn: (e: unknown) => void): () => void
  on(event: 'replay', fn: (active: boolean) => void): () => void
  on(event: 'alert', fn: (a: { id: number; price: number; direction: 'up' | 'down'; at: number }) => void): () => void
  on(event: 'lines', fn: (lines: Line[]) => void): () => void
  on(event: 'tool', fn: (tool: 'line' | null) => void): () => void
  readonly timeframe: Timeframe
  readonly destroyed: boolean
  destroy(): void
}

export function createChart(container: HTMLElement, options?: ChartOptions): Chart
export const TIMEFRAMES: Record<Timeframe, number>
/** Median bar-by-bar move of several assets: the "market" an asset is compared with. */
export function marketIndex(assets: Bar[][]): Bar[]
/** Light and dark palettes; pass to setTheme or the theme option. */
export const THEME: Record<string, string>
export const DARK: Record<string, string>
