/**
 * 入力欄の幅を、実際のフォントで文字を測って決める（文字数での見積もりはフォントが変わるとはみ出す）。
 * 白い楕円の入力は 13px / 500。
 */
let ctx: CanvasRenderingContext2D | null = null
let family = ''

export function measureText(s: string, size = 13, weight = 500): number {
  if (typeof document === 'undefined') return [...s].length * size * 0.62
  if (!ctx) {
    ctx = document.createElement('canvas').getContext('2d')
    family = getComputedStyle(document.documentElement).getPropertyValue('--sans').trim() || 'sans-serif'
  }
  if (!ctx) return [...s].length * size * 0.62
  ctx.font = `${weight} ${size}px ${family}`
  return ctx.measureText(s).width
}

/** 文字が収まる幅（px 文字列）。余白 4px、最小・最大で挟む */
export function fitWidth(s: string, min: number, max: number, opts: { size?: number; mono?: boolean } = {}): string {
  const w = opts.mono ? [...s].length * (opts.size ?? 12) * 0.62 : measureText(s, opts.size ?? 13)
  return `${Math.max(min, Math.min(max, Math.ceil(w) + 4))}px`
}
