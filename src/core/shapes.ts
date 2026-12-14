/**
 * Scratch（scratch-blocks / Blockly zelos レンダラー）と同じ形をつくる SVG パス。
 * 数値は Scratch の単位（GRID_UNIT=4）を SCALE 倍したもの。
 *
 *   角丸 4 / 凹凸: 左から 12・幅 36・深さ 8 / 最小の高さ 48 / C の背骨 16 / C の下腕 24
 *   凹凸の曲線は scratch.mit.edu のエディタが実際に出力しているパスと同じ。
 *
 * Scratch 本家は 0.675 倍で表示しているが、日本語を 13px で読めるように少し大きめにしている。
 */
export const SCALE = 0.8125

const u = (n: number) => +(n * SCALE).toFixed(3)

export const SHAPE = {
  corner: u(4),
  notchLeft: u(12),
  notchWidth: u(36),
  notchHeight: u(8),
  spine: u(16),
  minHeight: u(48),
  armHeight: u(40),
  footHeight: u(24),
  emptyMouth: u(24),
  inputHeight: u(32),
  hatDome: u(22) * 0.75,
  hatWidth: u(96),
}

/** 凹凸 1 個ぶん。dir=1 は左→右（上辺の凹み）、dir=-1 は右→左（下辺の凸） */
function notch(dir: 1 | -1): string {
  const d = (n: number) => u(n * dir)
  const v = (n: number) => u(n)
  return (
    `c ${d(2)},0 ${d(3)},${v(1)} ${d(4)},${v(2)} ` +
    `l ${d(4)},${v(4)} ` +
    `c ${d(1)},${v(1)} ${d(2)},${v(2)} ${d(4)},${v(2)} ` +
    `h ${d(12)} ` +
    `c ${d(2)},0 ${d(3)},${-v(1)} ${d(4)},${-v(2)} ` +
    `l ${d(4)},${-v(4)} ` +
    `c ${d(1)},${-v(1)} ${d(2)},${-v(2)} ${d(4)},${-v(2)} `
  )
}

const r = SHAPE.corner
const arcOut = (dx: number, dy: number) => `a ${r} ${r} 0 0,1 ${dx},${dy} `
const arcIn = (dx: number, dy: number) => `a ${r} ${r} 0 0,0 ${dx},${dy} `

/** 上辺（左上の角〜右上の角の手前まで） */
function topEdge(w: number, notched: boolean): string {
  if (!notched) return `M 0,${r} ${arcOut(r, -r)}H ${w - r} `
  return `M 0,${r} ${arcOut(r, -r)}H ${SHAPE.notchLeft} ${notch(1)}H ${w - r} `
}

/** 下辺（右下の角〜左下の角）。tab=false なら凸なし（最後のブロック用ではなく「終わる」系用） */
function bottomEdge(w: number, h: number, tab: boolean): string {
  let p = `V ${h - r} ${arcOut(-r, r)}`
  if (tab) p += `H ${SHAPE.notchLeft + SHAPE.notchWidth} ${notch(-1)}`
  p += `H ${r} ${arcOut(-r, -r)}Z`
  return p
}

/** ふつうの命令ブロック */
export function stackPath(w: number, h: number, opts: { tab?: boolean } = {}): string {
  return topEdge(w, true) + arcOut(r, r) + bottomEdge(w, h, opts.tab !== false)
}

/** C ブロック。mouths は口の上端・下端（ブロック上端からの px） */
export function cPath(w: number, h: number, mouths: Array<{ top: number; bottom: number }>): string {
  const sp = SHAPE.spine
  let p = topEdge(w, true) + arcOut(r, r)
  for (const m of mouths) {
    p += `V ${m.top - r} ${arcOut(-r, r)}`
    p += `H ${sp + SHAPE.notchLeft + SHAPE.notchWidth} ${notch(-1)}`
    p += `H ${sp + r} ${arcIn(-r, r)}`
    p += `V ${m.bottom - r} ${arcIn(r, r)}`
    p += `H ${sp + SHAPE.notchLeft} ${notch(1)}`
    p += `H ${w - r} ${arcOut(r, r)}`
  }
  return p + bottomEdge(w, h, true)
}

/** イベントの帽子ブロック（左上がドーム） */
export function hatPath(w: number, h: number): string {
  const top = SHAPE.hatDome
  const hw = SHAPE.hatWidth
  return (
    `M 0,${top} c ${u(25)},${-u(22)} ${u(71)},${-u(22)} ${hw},0 ` +
    `H ${w - r} ${arcOut(r, r)}` +
    bottomEdge(w, h, true)
  )
}

/** 真偽（六角形）。左右のとがりは高さの半分 */
export function hexPath(w: number, h: number): string {
  const p = Math.min(h / 2, w / 2)
  return `M ${p},0 H ${w - p} L ${w},${h / 2} L ${w - p},${h} H ${p} L 0,${h / 2} Z`
}
