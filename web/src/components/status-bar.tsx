import type { ReactNode } from "react"
import { Popover as PopoverPrimitive } from "@base-ui/react/popover"
import { GitBranchIcon, LayersIcon } from "lucide-react"

import { AgentIcon } from "@/components/agent-icon"
import { MiddleTruncate } from "@/components/middle-truncate"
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

/** An item that opens its details above the bar. */
function StatusPopover({
  label,
  title,
  className,
  align = "end",
  openOnHover = false,
  onOpen,
  trigger,
  children,
}: {
  label: string
  title: string
  className?: string
  /** The end of the bar the item is at. */
  align?: "start" | "end"
  /** A preview: resting on the item opens it too, in place of a tooltip. */
  openOnHover?: boolean
  onOpen?: () => void
  trigger: ReactNode
  children: ReactNode
}) {
  return (
    <PopoverPrimitive.Root onOpenChange={(open) => open && onOpen?.()}>
      <PopoverPrimitive.Trigger
        aria-label={label}
        title={openOnHover ? undefined : title}
        openOnHover={openOnHover}
        delay={200}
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
 * Where a session with several repositories and folders works (user): after the Project tab's icon, how many are
 * worktrees of its own in grey, a line, and how many other sessions may change too in amber (as in the
 * Project tab). A zero is left out. With only one repository its branch shows when
 * the branch picker is not in the bar. A click opens or closes the Project tab.
 */
export function PlaceStatus({
  entries,
  showBranch,
  open,
  onToggle,
}: {
  /** The project's folders, without the one Tango made for itself. */
  entries: ProjectFolder[]
  /** The branch picker is not in the bar: the branch of the only repository shows here. */
  showBranch: boolean
  open: boolean
  onToggle: () => void
}) {
  // A plain folder with repositories under it counts as those.
  const places = entries.filter(
    (entry) => entry.repo || entry.nested || !entries.some((other) => other.nested && other.folder === entry.folder)
  )
  const repos = places.filter((entry) => entry.repo)
  const several = places.length > 1
  // Of one repository only: beside a count, a branch does not say whose it is (user).
  const branch = showBranch && repos.length === 1 ? repos[0].branch : null
  if (!several && !branch) return null
  const separate = ownWorktrees(places)
  const own = places.filter((entry) => separate.has(entry.folder)).length
  const shared = places.length - own
  const title = [
    own > 0 && `${own} in ${own === 1 ? "a worktree" : "worktrees"} of this session`,
    shared > 0 && `${shared} that other sessions may change too`,
  ]
    .filter(Boolean)
    .join(", ")
  return (
    <button
      type="button"
      title={several ? `Repositories and folders: ${title}` : title}
      aria-label={`${branch ? `Branch ${branch}. ` : ""}Repositories and folders: ${title}. Show the Project tab`}
      aria-expanded={open}
      onClick={onToggle}
      // Only a branch name can be cut short.
      className={cn(STATUS_ITEM, branch ? "overflow-hidden" : "shrink-0")}
    >
      {branch && (
        <>
          <GitBranchIcon className="size-3.5 shrink-0" aria-hidden />
          <span className={cn("truncate", several && "mr-1.5")}>{branch}</span>
        </>
      )}
      {several && (
        <>
          <LayersIcon className="size-3.5 shrink-0" aria-hidden />
          {own > 0 && <span>{own}</span>}
          {own > 0 && shared > 0 && <span className="mx-0.5 h-3 w-px shrink-0 bg-current opacity-40" aria-hidden />}
          {shared > 0 && <span className="text-tg-attention-text">{shared}</span>}
        </>
      )}
    </button>
  )
}

/**
 * A branch icon for a session with several repositories (user): resting on it or clicking it shows the
 * branch of each, amber when it is not a worktree of the session's own (as in the Project tab).
 */
export function BranchesStatus({
  entries,
  onOpen,
}: {
  entries: ProjectFolder[]
  /** Asks for the list again: a branch may have been switched since it came. */
  onOpen: () => void
}) {
  const repos = entries.filter((entry) => entry.repo)
  if (repos.length < 2) return null
  const separate = ownWorktrees(repos)
  return (
    <StatusPopover
      label={`Branches of the ${repos.length} repositories`}
      title="Branches"
      openOnHover
      onOpen={onOpen}
      trigger={<GitBranchIcon className="size-3.5" aria-hidden />}
    >
      <ul aria-label="Branches" className="flex max-h-72 flex-col gap-1.5 overflow-y-auto text-xs">
        {repos.map((entry) => {
          const path = entry.nested ? entry.path : entry.folder
          return (
            <li key={`${entry.folder}\n${entry.path}`} title={entry.path} className="flex min-w-0 items-center justify-between gap-4">
              <MiddleTruncate text={path.split("/").filter(Boolean).pop() ?? path} />
              <span
                className={cn(
                  "max-w-3/5 shrink-0 truncate",
                  separate.has(entry.folder) ? "text-muted-foreground" : "text-tg-attention-text"
                )}
              >
                {entry.branch ?? "No commit"}
              </span>
            </li>
          )
        })}
      </ul>
    </StatusPopover>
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
