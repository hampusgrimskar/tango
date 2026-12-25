import { BookmarkIcon, BotIcon, GitBranchIcon, LayersIcon, TableOfContentsIcon } from "lucide-react"
import type { ReactNode } from "react"

import { SubagentStatus, SubagentStatusIcon, subagentTitle } from "@/components/subagent-card"
import { TITLE_BAR_END_WIDTH } from "@/components/title-bar"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import type { Subagent } from "@/lib/agent"
import { formatBinding, useKeybinds } from "@/lib/keybinds"
import { cn } from "@/lib/utils"

/** What the side panel can show; one at a time, picked by SideViewButtons or an item of the status bar. */
export type SideView = "git" | "bookmarks" | "project" | "outline" | "subagent"

const VIEWS: Record<SideView, { name: string; icon: typeof BotIcon }> = {
  git: { name: "Git", icon: GitBranchIcon },
  bookmarks: { name: "Bookmarks", icon: BookmarkIcon },
  project: { name: "Project", icon: LayersIcon },
  outline: { name: "Outline", icon: TableOfContentsIcon },
  subagent: { name: "Subagents", icon: BotIcon },
}

/** A view the panel offers now: what its icon says in its tooltip and badge. */
export interface SideViewInfo {
  id: SideView
  /** Under the name in the tooltip. */
  hint: string
  /** Something new in it the user has not seen: a dot on the icon. */
  dot?: boolean
}

/**
 * The side panel's views as icons in its top row: a click shows that view, a click on the one that
 * shows closes the panel. Counts are in the status bar, not here.
 */
export function SideViewButtons({
  views,
  open,
  onToggle,
}: {
  views: SideViewInfo[]
  /** The view that shows; null while the panel is closed. */
  open: SideView | null
  onToggle: (view: SideView) => void
}) {
  const keys = useKeybinds()
  if (views.length === 0) return null
  return (
    <div role="group" aria-label="Side panel views" className="flex items-center gap-0.5">
      {views.map(({ id, hint, dot }) => {
        const { name, icon: Icon } = VIEWS[id]
        // The Project and Bookmarks views have no shortcut.
        const binding = id === "project" || id === "bookmarks" ? null : keys[id]
        return (
          <Tooltip key={id}>
            <TooltipTrigger
              delay={300}
              render={
                <button
                  type="button"
                  aria-pressed={open === id}
                  aria-label={dot ? `${name}, new` : name}
                  onClick={() => onToggle(id)}
                  className={cn(
                    "no-drag flex size-7 shrink-0 items-center justify-center rounded-md outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/50",
                    // The open view: a neutral grey fill with a teal icon.
                    open === id
                      ? "bg-tg-row-active text-tg-accent"
                      : "text-muted-foreground hover:bg-tg-nav-hover hover:text-foreground"
                  )}
                />
              }
            >
              {/* The dot sits on the icon's corner, so it does not read as the count before it. */}
              <span className="relative">
                <Icon className="size-4" aria-hidden />
                {dot && <span aria-hidden className="absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-tg-attention" />}
              </span>
            </TooltipTrigger>
            <TooltipContent side="bottom">
              <span className="flex items-baseline justify-between gap-3">
                <span className="font-medium">{name}</span>
                {binding && <kbd className="font-sans opacity-70">{formatBinding(binding)}</kbd>}
              </span>
              <span className="block opacity-70">{hint}</span>
            </TooltipContent>
          </Tooltip>
        )
      })}
    </div>
  )
}

/**
 * The panel at the right of the window. The view icons (`views`) are in its top row, whose right end
 * TitleBarEnd lies over. In the Rounded themes the box starts under that row, as high as the chat's,
 * and the icons are the box's own first row (user): they switch what it shows.
 */
export function SidePanel({ views, children }: { views: ReactNode; children: ReactNode }) {
  return (
    <aside aria-label="Side panel" className="flex h-full min-w-0 flex-col bg-tg-side islands:bg-transparent">
      <header style={{ paddingRight: TITLE_BAR_END_WIDTH }} className="flex h-10 shrink-0 items-center pl-1.5">
        <div className="contents islands:hidden">{views}</div>
        <div className="h-full min-w-0 flex-1 [-webkit-app-region:drag]" />
      </header>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden islands:rounded-xl islands:border islands:bg-tg-side">
        <div className="hidden h-10 shrink-0 items-center border-b border-sidebar-border px-1.5 islands:flex">{views}</div>
        <div className="min-h-0 flex-1 overflow-hidden">{children}</div>
      </div>
    </aside>
  )
}

/** The Subagents view: every subagent of the conversation; a click shows its work in the viewer. */
export function SubagentList({
  subagents,
  selected,
  onOpen,
}: {
  subagents: Subagent[]
  /** The one shown now, if any. */
  selected: string | null
  onOpen: (id: string) => void
}) {
  if (subagents.length === 0) {
    return <p className="p-3 text-xs text-muted-foreground">The agent has not started any subagents.</p>
  }
  return (
    <ul aria-label="Subagents" className="flex h-full flex-col gap-0.5 overflow-y-auto p-1.5">
      {subagents.map((subagent) => (
        <li key={subagent.id}>
          <button
            type="button"
            aria-current={subagent.id === selected ? "true" : undefined}
            onClick={() => onOpen(subagent.id)}
            className={cn(
              "flex w-full min-w-0 items-start gap-2 rounded-md px-2 py-1.5 text-left outline-none hover:bg-tg-side-hover focus-visible:ring-2 focus-visible:ring-ring/50",
              subagent.id === selected && "bg-tg-side-selected"
            )}
          >
            <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center">
              <SubagentStatusIcon subagent={subagent} />
            </span>
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="truncate">{subagentTitle(subagent)}</span>
              <span className="truncate text-xs text-muted-foreground">
                <SubagentStatus subagent={subagent} />
              </span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  )
}
