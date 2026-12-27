import { ChevronUpIcon } from "lucide-react"
import { useEffect, useRef, useState, type ReactNode } from "react"

import { useFolded, type TabFold } from "@/lib/fold-tabs"
import { cn } from "@/lib/utils"

/**
 * A tab that sticks up from behind the prompt box and rolls up into a list. It folds down behind the
 * box while the user reads further up (`fold`), but not while it needs them (`keep`), its list is open
 * or it has the keyboard focus.
 */
export function PromptTab({
  fold,
  keep,
  expanded,
  onExpandedChange,
  label,
  summary,
  children,
}: {
  fold: TabFold
  keep: boolean
  expanded: boolean
  onExpandedChange: (expanded: boolean) => void
  /** What the button says to a screen reader and in its tooltip; without it, the summary's text. */
  label?: string
  /** What the rolled down tab shows. */
  summary: ReactNode
  children: ReactNode
}) {
  const [keyboard, setKeyboard] = useState(false)
  const folded = useFolded(fold)
  const root = useRef<HTMLDivElement>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  const hidden = folded && !keep && !expanded && !keyboard
  // A press outside it rolls it down again.
  useEffect(() => {
    if (!expanded) return
    const close = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) onExpandedChange(false)
    }
    document.addEventListener("pointerdown", close)
    return () => document.removeEventListener("pointerdown", close)
  }, [expanded, onExpandedChange])
  const header = "flex items-center gap-1.5 pr-2.5 pl-2"
  const chevron = (
    <ChevronUpIcon
      className={cn("size-3.5 shrink-0 transition-transform duration-300", expanded && "rotate-180")}
      aria-hidden
    />
  )
  return (
    // As high as the rolled down tab, so nothing moves when it rolls up over the conversation. The
    // prompt box comes after it and covers its bottom edge (-mb-3).
    <div
      ref={root}
      inert={hidden}
      className={cn(
        "relative -mb-3 h-11.25 ease-out [interpolate-size:allow-keywords] transition-[width,translate] [transition-duration:300ms,180ms] motion-reduce:transition-none",
        // Open, it takes its width in the row, so the tab beside it moves over and stays in reach.
        // With too little room, the list is what gets narrower.
        expanded ? "w-80 min-w-48 shrink" : "w-max shrink-0",
        hidden && "translate-y-full"
      )}
      onFocus={(event) => setKeyboard(event.target.matches(":focus-visible"))}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setKeyboard(false)
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !expanded) return
        event.stopPropagation()
        onExpandedChange(false)
        toggle.current?.focus()
      }}
    >
      {/* The tab itself lies over the row, to grow upwards; this gives the row its width. */}
      <div aria-hidden className={cn(header, "invisible h-0 overflow-hidden border-x text-xs")}>
        {summary}
        {/* The button's spacer: its gap counts too, else the summary is cut off. */}
        <span className="flex-1" />
        {chevron}
      </div>
      <div
        className={cn(
          "pointer-events-auto absolute bottom-0 left-0 w-full animate-in overflow-hidden rounded-t-xl border border-b-0 bg-muted text-xs text-muted-foreground transition-[translate] duration-300 ease-out slide-in-from-bottom-full motion-reduce:animate-none motion-reduce:transition-none",
          !expanded && "hover:-translate-y-0.5"
        )}
      >
        <button
          ref={toggle}
          type="button"
          aria-expanded={expanded}
          aria-label={label}
          title={label}
          onClick={() => onExpandedChange(!expanded)}
          className={cn(
            header,
            "w-full min-w-0 cursor-pointer py-[7px] outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset"
          )}
        >
          {summary}
          <span aria-hidden className="flex-1" />
          {chevron}
        </button>
        {/* Rolls up from no height to its own; inert while it has none. */}
        <div
          inert={!expanded}
          className={cn(
            "grid transition-[grid-template-rows] duration-300 ease-out motion-reduce:transition-none",
            expanded ? "grid-rows-[1fr]" : "grid-rows-[0fr]"
          )}
        >
          {/* w-0 min-w-full: the rows do not set how wide the rolled down tab is. */}
          <div className="min-h-0 w-0 min-w-full overflow-hidden">{children}</div>
        </div>
        {/* Behind the prompt box. */}
        <div className="h-3" />
      </div>
    </div>
  )
}
