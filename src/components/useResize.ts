import { onBeforeUnmount, onMounted, onUpdated } from 'vue'

/**
 * 要素のサイズが変わったら cb を呼ぶ。対象は描画のたびに取り直す（行や口が増減するため）。
 * SVG の形（Scratch のブロック外形）を DOM の大きさに合わせて描くのに使う。
 */
export function useResize(targets: () => Array<Element | null | undefined>, cb: () => void) {
  let ro: ResizeObserver | null = null
  let observed: Element[] = []

  function sync() {
    if (!ro) return
    const next = targets().filter((t): t is Element => !!t)
    if (next.length === observed.length && next.every((t, i) => t === observed[i])) return
    ro.disconnect()
    observed = next
    for (const t of next) ro.observe(t)
  }

  onMounted(() => {
    ro = new ResizeObserver(() => cb())
    sync()
    cb()
  })
  onUpdated(() => {
    sync()
    cb()
  })
  onBeforeUnmount(() => {
    ro?.disconnect()
    ro = null
  })
}
