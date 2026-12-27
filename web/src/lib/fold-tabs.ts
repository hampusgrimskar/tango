import { useEffect, useState, useSyncExternalStore, type RefObject } from "react"

/** Scrolled up further than this by the user, the tabs on the prompt box fold down behind it. */
const FOLD_DISTANCE = 80
/** This close to the end they come back. In between they stay as they are. */
const UNFOLD_DISTANCE = 24
/** A scroll this long after the user's last wheel, touch or key is still theirs (momentum, smooth scrolling). */
const INPUT_MS = 200
const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "])

/**
 * Whether the tabs are folded. A store, not state of the app: only the tabs render when it changes,
 * not the conversation.
 */
function createTabFold() {
  const state = { scrolled: false, hovered: false, focused: false }
  const listeners = new Set<() => void>()
  const set = (change: Partial<typeof state>) => {
    Object.assign(state, change)
    listeners.forEach((listener) => listener())
  }
  return {
    set,
    folded: () => state.scrolled && !state.hovered && !state.focused,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}

export type TabFold = ReturnType<typeof createTabFold>

export function useFolded(fold: TabFold) {
  return useSyncExternalStore(fold.subscribe, fold.folded)
}

/**
 * Folds the tabs from the scrolling of `scrollRef` (the conversation). Only the user's own scrolling up
 * folds them: new messages, content changing height and a resized window never do.
 */
export function useTabFold(scrollRef: RefObject<HTMLElement | null>, contentRef: RefObject<HTMLElement | null>, sessionKey: string) {
  const [fold] = useState(createTabFold)

  // Another session starts at its end.
  useEffect(() => {
    fold.set({ scrolled: false })
  }, [fold, sessionKey])

  useEffect(() => {
    const el = scrollRef.current
    const content = contentRef.current
    if (!el || !content) return
    let until = 0
    let dragging = false
    let last = el.scrollTop
    const distance = () => el.scrollHeight - el.clientHeight - el.scrollTop
    const input = () => {
      until = performance.now() + INPUT_MS
    }
    // The conversation scrolls under this pointer, so it is not on the prompt box, whatever was last
    // reported: a box that moves from under a resting pointer gets no "leave".
    const onPointerScroll = () => {
      input()
      fold.set({ hovered: false })
    }
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement
      if (SCROLL_KEYS.has(event.key) && !target.closest("input, textarea, [contenteditable]")) input()
    }
    // The scrollbar: a press on the element itself, not on anything in it.
    const onPointerDown = (event: PointerEvent) => {
      dragging = event.target === el
    }
    const onPointerUp = () => {
      dragging = false
    }
    // A release over the scrollbar does not always arrive: a move without a button ends the drag too.
    const onPointerMove = (event: PointerEvent) => {
      if (event.buttons === 0) dragging = false
    }
    const onScroll = () => {
      const up = el.scrollTop < last
      last = el.scrollTop
      const mine = dragging || performance.now() < until
      if (mine && !dragging) input()
      if (distance() <= UNFOLD_DISTANCE) fold.set({ scrolled: false })
      // Scrolling up also folds them under a prompt box that has the focus.
      else if (mine && up && distance() > FOLD_DISTANCE) fold.set({ scrolled: true, focused: false })
    }
    // The end came to the view without a scroll (a group folded, a taller window).
    const observer = new ResizeObserver(() => {
      if (distance() <= UNFOLD_DISTANCE) fold.set({ scrolled: false })
    })
    observer.observe(el)
    observer.observe(content)
    el.addEventListener("scroll", onScroll, { passive: true })
    el.addEventListener("wheel", onPointerScroll, { passive: true })
    el.addEventListener("touchmove", onPointerScroll, { passive: true })
    el.addEventListener("pointerdown", onPointerDown)
    window.addEventListener("pointerup", onPointerUp)
    window.addEventListener("pointermove", onPointerMove)
    window.addEventListener("keydown", onKey)
    return () => {
      observer.disconnect()
      el.removeEventListener("scroll", onScroll)
      el.removeEventListener("wheel", onPointerScroll)
      el.removeEventListener("touchmove", onPointerScroll)
      el.removeEventListener("pointerdown", onPointerDown)
      window.removeEventListener("pointerup", onPointerUp)
      window.removeEventListener("pointermove", onPointerMove)
      window.removeEventListener("keydown", onKey)
    }
  }, [fold, scrollRef, contentRef])

  return fold
}
