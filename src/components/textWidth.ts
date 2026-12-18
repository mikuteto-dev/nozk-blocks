/**
 * 入力欄の幅を、実際のフォントで文字を測って決める。
 * 文字列が長くなっても途中で切らず、ブロック自体を文字列長に合わせて伸ばす。
 */
let ctx: CanvasRenderingContext2D | null = null
let sansFamily = ''
let monoFamily = ''

function estimateWidth(s: string, size: number): number {
  let w = 0
  for (const ch of s) {
    const cp = ch.codePointAt(0) ?? 0
    w += cp > 0x7f ? size * 1.04 : size * 0.64
  }
  return w
}

export function measureText(s: string, size = 13, weight = 500, mono = false): number {
  if (!s) return 0
  if (typeof document === 'undefined') return estimateWidth(s, size)
  if (!ctx) {
    ctx = document.createElement('canvas').getContext('2d')
    const rootStyle = getComputedStyle(document.documentElement)
    sansFamily = rootStyle.getPropertyValue('--sans').replace(/\s+/g, ' ').trim() || 'sans-serif'
    monoFamily = rootStyle.getPropertyValue('--mono').replace(/\s+/g, ' ').trim() || 'monospace'
  }
  if (!ctx) return estimateWidth(s, size)
  const family = mono ? monoFamily : sansFamily
  ctx.font = `${weight} ${size}px ${family}`
  return ctx.measureText(s).width
}

export interface FitWidthOpts {
  size?: number
  weight?: number
  mono?: boolean
  /** .num (tabular-nums) のとき数字を等幅の最大幅で測る */
  tabular?: boolean
  /** input.lit-inline (padding 0 8px + border 1px = 左右計 18px が border-box に含まれる) */
  inline?: boolean
  /** 追加の左右余白（省略時は inline=26, 通常=10） */
  pad?: number
  /** 空文字のときに表示される placeholder */
  placeholder?: string
  max?: number
}

/** 文字が隠れずに収まる幅（px 文字列） */
export function fitWidth(s: string, min: number, opts: FitWidthOpts = {}): string {
  const raw = s.length > 0 ? s : (opts.placeholder ?? '')
  const sample = opts.tabular ? raw.replace(/\d/g, '8') : raw
  const size = opts.size ?? 13
  const weight = opts.weight ?? 500
  const w = measureText(sample, size, weight, Boolean(opts.mono))
  const pad = opts.pad ?? (opts.inline ? 26 : 10)
  const max = opts.max ?? 4096
  return `${Math.max(min, Math.min(max, Math.ceil(w) + pad))}px`
}
