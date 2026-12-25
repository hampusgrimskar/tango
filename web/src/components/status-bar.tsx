import type { ReactNode } from "react"
import { Popover as PopoverPrimitive } from "@base-ui/react/popover"
import { BookmarkIcon, BotIcon, LayersIcon } from "lucide-react"

import { AgentIcon } from "@/components/agent-icon"
import { tokens } from "@/components/plan-panel"
import { QuotaDetails, UsageDetails } from "@/components/usage-details"
import type { ProjectFolder, Usage } from "@/lib/agent"
import { highestLimit, QUOTA_WARNING, resetText, type QuotaPool } from "@/lib/quota"
import { ownWorktrees } from "@/lib/terminal-places"
import { cn } from "@/lib/utils"

/** The look of every item in the bar. */
export const STATUS_ITEM =
  "inline-flex h-6 min-w-0 items-center gap-1 rounded-[calc(var(--radius)-3px)] px-1.5 text-xs text-muted-foreground tabular-nums outline-none transition-colors hover:bg-muted hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 dark:hover:bg-muted/50"

/** The context ring is in the text colour from this much on, where the sessions list shows the number. */
const CONTEXT_NEAR = 70

/**
 * The bar along the bottom of the window. The account's plan limit is at the left end (`left`), the
 * session's items at the right end: the ones that always show (project, context window) last, so
 * they stay in place while the others come and go on their left. Things about the current reply (the plan, the notification prompt) stay above the
 * prompt box.
 */
export function StatusBar({ left, children }: { left: ReactNode; children: ReactNode }) {
  return (
    <footer
      aria-label="Status"
      className="flex h-7 shrink-0 items-center gap-1 border-t border-sidebar-border bg-tg-bar px-2 islands:border-t-0 text-xs text-muted-foreground"
    >
      {left}
      <div className="ml-auto flex min-w-0 items-center gap-1">{children}</div>
    </footer>
  )
}

/** The number of subagents at work; a click opens or closes the Subagents view. */
export function SubagentsStatus({ working, open, onToggle }: { working: number; open: boolean; onToggle: () => void }) {
  if (working === 0) return null
  const label = `${working} subagent${working === 1 ? "" : "s"} working`
  return (
    <button type="button" title={label} aria-label={`${label}. Show them`} aria-expanded={open} onClick={onToggle} className={cn(STATUS_ITEM, "shrink-0")}>
      <BotIcon className="size-3.5" aria-hidden />
      {working}
    </button>
  )
}

/**
 * The number of bookmarks, with a dot while the agent has added some the user has not seen; a click
 * opens or closes the Bookmarks view.
 */
export function BookmarksStatus({ count, unseen, open, onToggle }: { count: number; unseen: number; open: boolean; onToggle: () => void }) {
  if (count === 0) return null
  const label = `${count} bookmark${count === 1 ? "" : "s"}${unseen > 0 ? `, ${unseen} new` : ""}`
  return (
    <button type="button" title={label} aria-label={`${label}. Show them`} aria-expanded={open} onClick={onToggle} className={cn(STATUS_ITEM, "shrink-0")}>
      <span className="relative">
        <BookmarkIcon className="size-3.5" aria-hidden />
        {unseen > 0 && <span aria-hidden className="absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-tg-attention" />}
      </span>
      {count}
    </button>
  )
}

/** An item that opens its details above the bar. */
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
  /** The end of the bar the item is at. */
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
 * Opens the Project view, and says where the session works (user): after that view's icon, the number of
 * the project's repositories and folders, in amber when other sessions may change any of them (as in the
 * Project view). No number until the folders are known. A click opens or closes the Project view.
 */
export function PlaceStatus({
  entries,
  open,
  onToggle,
}: {
  /** The project's folders, without the one Tango made for itself; null until they are known. */
  entries: ProjectFolder[] | null
  open: boolean
  onToggle: () => void
}) {
  // A plain folder with repositories under it counts as those.
  const places = entries?.filter(
    (entry) => entry.repo || entry.nested || !entries.some((other) => other.nested && other.folder === entry.folder)
  )
  const separate = ownWorktrees(places ?? [])
  const own = places?.filter((entry) => separate.has(entry.folder)).length ?? 0
  const shared = (places?.length ?? 0) - own
  const title = places
    ? `Repositories and folders: ${own} in worktrees of this session, ${shared} that other sessions may change too`
    : "Project"
  return (
    <button
      type="button"
      title={title}
      aria-label={`${title}. Show the Project view`}
      aria-expanded={open}
      onClick={onToggle}
      className={cn(STATUS_ITEM, "shrink-0")}
    >
      <LayersIcon className="size-3.5 shrink-0" aria-hidden />
      {places && <span className={shared > 0 ? "text-tg-attention-text" : undefined}>{places.length}</span>}
    </button>
  )
}

/**
 * The plan limit closest to being used up, after the icon of the connector it belongs to: "5-hour limit 62%". In the text colour and with its reset
 * time from QUOTA_WARNING on, red when reached. A click shows every limit.
 */
export function QuotaStatus({ pools, connector }: { pools: QuotaPool[]; connector?: { id: string; name: string } }) {
  const meter = highestLimit(pools)
  if (!meter) return null
  const used = Math.min(100, Math.max(0, Math.round(meter.usedPercent ?? 0)))
  const reached = meter.status === "exceeded" || used >= 100
  const close = reached || used >= QUOTA_WARNING
  const reset = meter.resetsAt ? resetText(meter.resetsAt) : ""
  const value = reached ? "reached" : `${used}%`
  return (
    <StatusPopover
      label={`${connector ? `${connector.name}, ` : ""}${meter.label}: ${reached ? "reached" : `${used}% used`}${reset ? `, resets ${reset}` : ""}. Show all limits`}
      title="Plan limits"
      align="start"
      className={reached ? "text-destructive hover:text-destructive aria-expanded:text-destructive" : close ? "text-foreground" : undefined}
      trigger={
        <>
          {connector && <AgentIcon connectorId={connector.id} className="size-3.5" />}
          {meter.label} {value}
          {close && reset && <span className="text-muted-foreground">· resets {reset}</span>}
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
