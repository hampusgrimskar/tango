import { ChevronUpIcon, Undo2Icon } from "lucide-react"
import { useEffect, useRef, useState } from "react"

import { AgentIcon } from "@/components/agent-icon"
import { SubsessionSummary } from "@/components/subsession-summary"
import { Spinner } from "@/components/ui/spinner"
import type { SavedSession } from "@/lib/agent"
import { useFolded, type TabFold } from "@/lib/fold-tabs"
import { formatDuration } from "@/lib/tool-groups"
import { useClock } from "@/lib/use-now"
import { cn, timeAgo } from "@/lib/utils"

/**
 * A tab that sticks up from behind the prompt box, in a session with subsessions and in those: it
 * lists the other sessions of the family, to open one. In a subsession the main session is on top.
 * It folds down behind the box while the user reads further up (`fold`), but not while a subsession waits
 * for them, its list is open or it has the keyboard focus.
 */
export function SubsessionTab({
  sessions,
  openId,
  onOpen,
  fold,
}: {
  sessions: SavedSession[]
  openId: string
  onOpen: (session: SavedSession) => void
  fold: TabFold
}) {
  const [expanded, setExpanded] = useState(false)
  const [keyboard, setKeyboard] = useState(false)
  const folded = useFolded(fold)
  const root = useRef<HTMLDivElement>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  // A press outside it rolls it down again.
  useEffect(() => {
    if (!expanded) return
    const close = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setExpanded(false)
    }
    document.addEventListener("pointerdown", close)
    return () => document.removeEventListener("pointerdown", close)
  }, [expanded])
  const open = sessions.find((s) => s.id === openId)
  const main = open?.parent ? sessions.find((s) => s.id === open.parent) : open
  const children = main ? sessions.filter((s) => s.parent === main.id) : []
  // The open one is not listed: it is on screen.
  const others = children.filter((s) => s.id !== openId)
  const working = children.filter((s) => s.state === "running")
  const now = useClock(working.length > 0)
  if (!main || children.length === 0) return null
  const hidden = folded && !expanded && !keyboard && !children.some((s) => s.state === "waiting")
  const since = Math.min(...working.map((s) => s.turnStarted ?? now))
  const show = (session: SavedSession) => {
    setExpanded(false)
    onOpen(session)
  }
  const row =
    "flex h-7 w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 text-left text-tg-text-2 outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset"
  return (
    // As high as the rolled down tab, so the conversation does not move when it rolls up over it. The
    // prompt box comes after it and covers its bottom edge (-mb-3).
    <div
      ref={root}
      inert={hidden}
      className={cn(
        "relative -mb-3 ml-4 h-11.25 min-w-0 flex-1 transition-transform duration-[180ms] ease-out motion-reduce:transition-none",
        hidden && "translate-y-full"
      )}
      onFocus={(event) => setKeyboard(event.target.matches(":focus-visible"))}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setKeyboard(false)
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !expanded) return
        event.stopPropagation()
        setExpanded(false)
        toggle.current?.focus()
      }}
    >
      <div
        className={cn(
          "pointer-events-auto absolute bottom-0 left-0 animate-in overflow-hidden rounded-t-xl border border-b-0 bg-muted text-xs text-muted-foreground transition-[width,translate] duration-300 ease-out [interpolate-size:allow-keywords] slide-in-from-bottom-full motion-reduce:animate-none motion-reduce:transition-none",
          expanded ? "w-80 max-w-[calc(100vw-2rem)]" : "w-max max-w-full hover:-translate-y-0.5"
        )}
      >
        <button
          ref={toggle}
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
          className="flex w-full min-w-0 cursor-pointer items-center gap-1.5 py-[7px] pr-2.5 pl-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset"
        >
          <SubsessionSummary sessions={children} />
          {working.length > 0 && (
            <span className="flex shrink-0 items-center gap-1 tabular-nums">
              <Spinner className="size-3 text-tg-accent motion-reduce:animate-none" aria-hidden />
              {formatDuration(now - since)}
            </span>
          )}
          <span aria-hidden className="flex-1" />
          <ChevronUpIcon
            className={cn("size-3.5 shrink-0 transition-transform duration-300", expanded && "rotate-180")}
            aria-hidden
          />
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
          <div className="min-h-0 w-0 min-w-full overflow-hidden">
            <ul aria-label="Other sessions" className="max-h-60 overflow-y-auto border-t p-1">
              {main.id !== openId && (
                <li>
                  <button type="button" title={main.title || "New session"} onClick={() => show(main)} className={row}>
                    <Undo2Icon className="size-3.5 shrink-0" aria-hidden />
                    Main session
                  </button>
                </li>
              )}
              {others.map((session) => (
                <li key={session.id}>
                  <button type="button" onClick={() => show(session)} className={row}>
                    <AgentIcon connectorId={session.connectorId} className="size-3.5 shrink-0" />
                    <span className="min-w-0 flex-1 truncate">{session.title || "New session"}</span>
                    <span className="shrink-0 font-normal text-muted-foreground tabular-nums">
                      {session.state === "running" ? (
                        <Spinner className="size-3 text-tg-accent motion-reduce:animate-none" aria-label="Working" />
                      ) : session.state === "waiting" ? (
                        <span className="font-medium text-tg-attention-text">Approve</span>
                      ) : session.state === "error" ? (
                        <span className="text-tg-diff-del">Failed</span>
                      ) : (
                        timeAgo(session.updatedAt, now)
                      )}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </div>
        {/* Behind the prompt box. */}
        <div className="h-3" />
      </div>
    </div>
  )
}
