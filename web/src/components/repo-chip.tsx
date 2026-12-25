import { GitBranchIcon } from "lucide-react"

import { STATUS_ITEM } from "@/components/status-bar"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import type { RepoInfo } from "@/lib/agent"
import { cn } from "@/lib/utils"

/**
 * The changes of the conversation's repositories, in the status bar while there are any: "+120 −30". The tooltip has them per
 * repository. A click opens or closes the Git panel.
 */
export function RepoChip({ repos, open, onToggle }: { repos: RepoInfo[]; open: boolean; onToggle: () => void }) {
  const changed = repos.filter((repo) => repo.files > 0)
  const files = changed.reduce((sum, repo) => sum + repo.files, 0)
  const added = changed.reduce((sum, repo) => sum + repo.added, 0)
  const removed = changed.reduce((sum, repo) => sum + repo.removed, 0)
  const more = changed.some((repo) => repo.truncated) ? "+" : ""
  const where = changed.length > 1 ? ` in ${changed.length} repos` : ""
  const summary = `${files}${more} changed file${files === 1 ? "" : "s"}, ${added} lines added, ${removed} removed${where}`
  return (
    <Tooltip>
      <TooltipTrigger
        delay={300}
        render={
          <button
            type="button"
            aria-expanded={open}
            aria-label={`${summary}. Review them`}
            onClick={onToggle}
            className={cn(STATUS_ITEM, "shrink-0")}
          />
        }
      >
        {/* Binary files only: no lines to count, so the files are. */}
        {added === 0 && removed === 0 && `${files}${more} changed`}
        {added > 0 && <span className="text-tg-diff-add">+{added}</span>}
        {removed > 0 && <span className="text-tg-diff-del">−{removed}</span>}
      </TooltipTrigger>
      {/* Like a menu (light in the light theme, dark in the dark one), not the inverted tooltip. */}
      <TooltipContent
        side="top"
        align="start"
        className="max-w-xs bg-popover text-popover-foreground shadow-md ring-1 ring-foreground/10"
      >
        {repos.length === 0 ? (
          "No repositories"
        ) : (
          <ul className="flex flex-col gap-1.5">
            {repos.map((repo) => (
              <li key={repo.root} className="min-w-0">
                {/* The repository and its branch, then its changes below. */}
                <div className="flex min-w-0 items-center gap-2">
                  <span className="shrink-0 font-medium">{repo.name}</span>
                  {repo.branch && (
                    <span className="flex min-w-0 items-center gap-1 font-mono text-muted-foreground">
                      <GitBranchIcon aria-hidden className="size-3 shrink-0" />
                      <span className="truncate">{repo.branch}</span>
                    </span>
                  )}
                </div>
                <div className="font-mono">
                  {repo.files === 0 ? (
                    <span className="text-muted-foreground">clean</span>
                  ) : (
                    <>
                      <span className="text-tg-diff-add">+{repo.added}</span>{" "}
                      <span className="text-tg-diff-del">−{repo.removed}</span>
                      <span className="text-muted-foreground">
                        {" "}
                        in {repo.files}
                        {repo.truncated ? "+" : ""} file{repo.files === 1 ? "" : "s"}
                      </span>
                    </>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </TooltipContent>
    </Tooltip>
  )
}
