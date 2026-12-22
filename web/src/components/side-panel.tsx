import { BotIcon, FilesIcon, GitBranchIcon, LayersIcon, TableOfContentsIcon } from "lucide-react"
import type { ReactNode } from "react"

import { SubagentStatus, SubagentStatusIcon, subagentTitle } from "@/components/subagent-card"
import { TITLE_BAR_END_WIDTH } from "@/components/title-bar"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import type { Subagent } from "@/lib/agent"
import { formatBinding, useKeybinds } from "@/lib/keybinds"
import { cn } from "@/lib/utils"

/** What the side panel can show; one at a time, picked by the icons across its top. */
export type SideView = "git" | "files" | "project" | "outline" | "subagent"

const VIEWS: Record<SideView, { name: string; icon: typeof BotIcon }> = {
  git: { name: "Git", icon: GitBranchIcon },
  files: { name: "Files", icon: FilesIcon },
  project: { name: "Project", icon: LayersIcon },
  outline: { name: "Outline", icon: TableOfContentsIcon },
  subagent: { name: "Subagents", icon: BotIcon },
}

/** A view the panel offers now: what its icon says in its tooltip and badge. */
export interface SideViewInfo {
  id: SideView
  /** Under the name in the tooltip. */
  hint: string
  /** Beside the icon; none or 0: no badge. */
  badge?: number
}

/**
 * The panel at the right of the window: the views it offers as icons across its top (with a
 * count beside it where there is one) and the chosen view below. Its toggle lies
 * over the right end of that row (components/title-bar.tsx).
 */
export function SidePanel({
  views,
  view,
  onView,
  children,
}: {
  views: SideViewInfo[]
  view: SideView
  onView: (view: SideView) => void
  children: ReactNode
}) {
  const keys = useKeybinds()
  return (
    <aside aria-label="Side panel" className="flex h-full min-w-0 flex-col bg-tg-side islands:bg-transparent">
      <header style={{ paddingRight: TITLE_BAR_END_WIDTH }} className="flex h-10 shrink-0 pl-1.5 islands:mb-1.5 islands:h-7">
        <div role="tablist" aria-label="Side panel views" className="flex min-w-0 flex-1 items-center gap-0.5 [-webkit-app-region:drag]">
          {views.map(({ id, hint, badge }) => {
            const { name, icon: Icon } = VIEWS[id]
            // The Project view has no shortcut.
            const binding = id === "project" ? null : keys[id]
            return (
              <Tooltip key={id}>
                <TooltipTrigger
                  delay={300}
                  render={
                    <button
                      type="button"
                      role="tab"
                      aria-selected={view === id}
                      aria-label={name}
                      onClick={() => onView(id)}
                      className={cn(
                        "no-drag flex h-7 min-w-7 shrink-0 items-center justify-center gap-1 rounded-md px-1.5 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/50",
                        // The open view: a neutral grey fill with a teal icon.
                        view === id
                          ? "bg-tg-row-active text-tg-accent"
                          : "text-muted-foreground hover:bg-tg-nav-hover hover:text-foreground"
                      )}
                    />
                  }
                >
                  <Icon className="size-4" aria-hidden />
                  {badge ? (
                    <span className="text-xs leading-none tabular-nums">
                      {badge > 99 ? "99+" : badge}
                    </span>
                  ) : null}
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
      </header>
      <div className="min-h-0 flex-1 overflow-hidden islands:rounded-xl islands:border islands:bg-tg-side">{children}</div>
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
