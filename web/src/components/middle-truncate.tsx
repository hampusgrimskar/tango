import { useLayoutEffect, useRef, useState } from "react"

import { cn } from "@/lib/utils"

/** This much of a cut text is its start: long names often share that and differ at the end (user). */
const HEAD = 1 / 3

let canvas: CanvasRenderingContext2D | null = null

/** `text` as it fits in `width`: whole, or its start, "…" and its end. */
function fit(text: string, width: number, font: string): string {
  canvas ??= document.createElement("canvas").getContext("2d")
  if (!canvas) return text
  canvas.font = font
  if (canvas.measureText(text).width <= width) return text
  const chars = Array.from(text)
  const cut = (kept: number) => {
    const head = Math.round(kept * HEAD)
    // A dot before the "…" would read as one of its own.
    return `${chars.slice(0, head).join("").replace(/\.+$/, "")}…${chars.slice(chars.length - (kept - head)).join("")}`
  }
  // The most characters that fit.
  let low = 0
  let high = chars.length - 1
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (canvas.measureText(cut(mid)).width <= width) low = mid
    else high = mid - 1
  }
  return cut(low)
}

/** Text on one line that is cut after about a third of the room when it is too long, keeping its end. */
export function MiddleTruncate({ text, className }: { text: string; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null)
  const [shown, setShown] = useState(text)
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    const measure = () => {
      // Layout widths only: a popup zooms in as it opens, which getBoundingClientRect would count.
      if (element.scrollWidth <= element.clientWidth) return setShown(text)
      const style = getComputedStyle(element)
      setShown(fit(text, parseFloat(style.width), `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`))
    }
    measure()
    // The font may arrive after the first measure.
    void document.fonts.ready.then(measure)
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [text])
  return (
    // The whole text, unseen, gives the box its width; the cut one lies over it.
    <span ref={ref} className={cn("relative block min-w-0 overflow-hidden whitespace-pre", className)}>
      <span className="invisible">{text}</span>
      <span aria-hidden className="absolute inset-0">
        {shown}
      </span>
      <span className="sr-only">{text}</span>
    </span>
  )
}
