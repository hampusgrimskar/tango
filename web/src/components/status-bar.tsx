import { useState, type ReactNode } from "react"
import { Popover as PopoverPrimitive } from "@base-ui/react/popover"
import { BookmarkIcon } from "lucide-react"

import { AgentIcon } from "@/components/agent-icon"
import { tokens } from "@/components/plan-panel"
import { QuotaDetails, UsageDetails } from "@/components/usage-details"
import type { Usage } from "@/lib/agent"
import { useFolded, type TabFold } from "@/lib/fold-tabs"
import { highestLimit, QUOTA_WARNING, resetText, type QuotaPool } from "@/lib/quota"
import { cn } from "@/lib/utils"

/** The look of every status item. */
export const STATUS_ITEM =
  "inline-flex h-6 min-w-0 items-center gap-1 rounded-[calc(var(--radius)-3px)] px-1.5 text-xs text-muted-foreground tabular-nums outline-none transition-colors hover:bg-foreground/5 hover:text-foreground aria-expanded:bg-foreground/5 aria-expanded:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50"

/** The context ring is in the text colour from this much on, where the sessions list shows the number. */
const CONTEXT_NEAR = 70

/**
 * The session's items (bookmarks, changes), in a tab that sticks up from behind the prompt box, at its
 * right end. Not shown while it has none. It folds down behind the box while the user reads further up
 * (`fold`), unless it has something that needs them (`keep`) or the keyboard focus.
 */
export function StatusTab({ fold, keep, children }: { fold: TabFold; keep: boolean; children: ReactNode }) {
  const [keyboard, setKeyboard] = useState(false)
  const folded = useFolded(fold) && !keep && !keyboard
  return (
    // Not positioned: the subsessions' list rolls up over it, and the prompt box covers its bottom edge.
    <div
      role="group"
      aria-label="Status"
      inert={folded}
      onFocus={(event) => setKeyboard(event.target.matches(":focus-visible"))}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setKeyboard(false)
      }}
      className={cn(
        "pointer-events-auto -mb-3 mr-4 ml-auto flex h-11.25 shrink-0 items-start gap-0.5 rounded-t-xl border border-b-0 bg-muted px-1 pt-1 text-xs text-muted-foreground empty:hidden [&>button]:rounded-lg [&>button]:px-1.5",
        "transition-transform duration-[180ms] ease-out motion-reduce:transition-none",
        folded && "translate-y-full"
      )}
    >
      {children}
    </div>
  )
}

/**
 * The number of bookmarks in a badge on their icon, amber while the agent has added some the user has
 * not seen; a click opens or closes the Bookmarks view.
 */
export function BookmarksStatus({ count, unseen, open, onToggle }: { count: number; unseen: number; open: boolean; onToggle: () => void }) {
  if (count === 0) return null
  const label = `${count} bookmark${count === 1 ? "" : "s"}${unseen > 0 ? `, ${unseen} new` : ""}`
  return (
    <button type="button" title={label} aria-label={`${label}. Show them`} aria-expanded={open} onClick={onToggle} className={cn(STATUS_ITEM, "shrink-0")}>
      {/* Room at the right for the badge. */}
      <span className="relative mr-1.5">
        <BookmarkIcon className="size-3.5" aria-hidden />
        <span
          aria-hidden
          className={cn(
            "absolute -top-1.5 left-1.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full px-0.5 text-[10px] leading-none font-medium",
            unseen > 0 ? "bg-tg-attention text-black" : "bg-foreground/10 text-foreground"
          )}
        >
          {count}
        </span>
      </span>
    </button>
  )
}

/** An item that opens its details above it. */
function StatusPopover({
  label,
  title,
  className,
  align = "end",
  trigger,
  children,
}: {
  label: string
  title: string
  className?: string
  /** The end of its row the item is at. */
  align?: "start" | "end"
  trigger: ReactNode
  children: ReactNode
}) {
  return (
    <PopoverPrimitive.Root>
      <PopoverPrimitive.Trigger
        aria-label={label}
        title={title}
        className={cn(STATUS_ITEM, "shrink-0", className)}
      >
        {trigger}
      </PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Positioner side="top" align={align} sideOffset={6} className="isolate z-50 outline-none">
          <PopoverPrimitive.Popup
            aria-label={title}
            className="w-80 origin-(--transform-origin) rounded-lg bg-popover p-3 text-sm text-popover-foreground shadow-md ring-1 ring-foreground/10 duration-100 outline-none data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95"
          >
            {children}
          </PopoverPrimitive.Popup>
        </PopoverPrimitive.Positioner>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  )
}

/** A small ring that fills clockwise from the top, in the text colour. */
function Ring({ percent }: { percent: number }) {
  const circumference = 2 * Math.PI * 6
  const filled = (Math.min(100, Math.max(0, percent)) / 100) * circumference
  return (
    <svg viewBox="0 0 16 16" className="size-3.5 shrink-0 -rotate-90" aria-hidden>
      <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="2" className="opacity-30" />
      {filled > 0 && (
        <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="2" strokeDasharray={`${filled} ${circumference}`} />
      )}
    </svg>
  )
}

/**
 * The plan limit closest to being used up, after the icon of the connector it belongs to: "5-hour limit 62%". In the text colour and with its reset
 * time from QUOTA_WARNING on, red when reached. A click shows every limit. With `onlyWhenClose` it shows
 * from QUOTA_WARNING on only, without the reset time.
 */
export function QuotaStatus({
  pools,
  connector,
  onlyWhenClose,
}: {
  pools: QuotaPool[]
  connector?: { id: string; name: string }
  onlyWhenClose?: boolean
}) {
  const meter = highestLimit(pools)
  if (!meter) return null
  const used = Math.min(100, Math.max(0, Math.round(meter.usedPercent ?? 0)))
  const reached = meter.status === "exceeded" || used >= 100
  const close = reached || used >= QUOTA_WARNING
  if (onlyWhenClose && !close) return null
  const reset = meter.resetsAt ? resetText(meter.resetsAt) : ""
  const value = reached ? "reached" : `${used}%`
  return (
    <StatusPopover
      label={`${connector ? `${connector.name}, ` : ""}${meter.label}: ${reached ? "reached" : `${used}% used`}${reset ? `, resets ${reset}` : ""}. Show all limits`}
      title="Plan limits"
      align="start"
      // Gives way in a narrow sessions panel.
      className={cn(
        "shrink",
        reached ? "text-destructive hover:text-destructive aria-expanded:text-destructive" : close && "text-foreground"
      )}
      trigger={
        <>
          {connector && <AgentIcon connectorId={connector.id} className="size-3.5" />}
          <span className="min-w-0 truncate">
            {meter.label} {value}
            {close && reset && !onlyWhenClose && <span className="text-muted-foreground"> · resets {reset}</span>}
          </span>
        </>
      }
    >
      <QuotaDetails pools={pools} />
    </StatusPopover>
  )
}

/**
 * How full the context window is: a ring only (user), brighter from CONTEXT_NEAR on. The tooltip has
 * the percentage; a click shows the details and Compact.
 */
export function ContextStatus({ usage, onCompact }: { usage: Usage | null; onCompact?: () => void }) {
  if (!usage) return null
  // One decimal (Kiro reports e.g. 3.63), none when it is a whole number.
  const exact = `${Number(usage.percent.toFixed(1))}%`
  const counts = usage.used !== null && usage.size !== null ? `, ${tokens(usage.used)} of ${tokens(usage.size)} tokens` : ""
  return (
    <StatusPopover
      label={`Context window: ${exact} used${counts}. Show details`}
      title={`Context window: ${exact} used`}
      className={usage.percent >= CONTEXT_NEAR ? "text-foreground" : undefined}
      trigger={<Ring percent={usage.percent} />}
    >
      <UsageDetails usage={usage} onCompact={onCompact} />
    </StatusPopover>
  )
}
