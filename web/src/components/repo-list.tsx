import { ChevronRightIcon } from "lucide-react"
import type { ReactNode } from "react"

import { GAP, MAIN, MARK, PILL, ROW } from "@/components/git-layout"
import { MiddleTruncate } from "@/components/middle-truncate"
import type { RepoInfo } from "@/lib/agent"
import { cn } from "@/lib/utils"

/**
 * The conversation's repositories at the top of the Git view, also when it has one (user): each with its
 * branch and number of changed files. The rest of the view is about the one picked. Those without
 * changes are folded away; while they are, the picked one shows above them.
 */
export function RepoList({
  repos,
  selected,
  onSelect,
  branchOf,
  showUnchanged,
  onShowUnchanged,
}: {
  repos: RepoInfo[]
  selected: string | null
  onSelect: (root: string) => void
  /** A repository's branch: a click switches it, whichever is picked. */
  branchOf: (repo: RepoInfo) => ReactNode
  showUnchanged: boolean
  onShowUnchanged: (show: boolean) => void
}) {
  const changed = repos.filter((repo) => repo.files > 0 || (repo.root === selected && !showUnchanged))
  const unchanged = repos.filter((repo) => !changed.includes(repo))
  const row = (repo: RepoInfo) => {
    const picked = repo.root === selected
    // The picked one is told by its brighter text alone; the backdrop is for hover (user).
    const tone = picked ? "text-foreground" : "text-muted-foreground"
    return (
      <li key={repo.root} className={cn("flex h-7 shrink-0 items-center gap-2 rounded-md hover:bg-tg-side-hover", ROW, tone)}>
        <button
          type="button"
          aria-current={picked ? "true" : undefined}
          title={repo.root}
          onClick={() => !picked && onSelect(repo.root)}
          className={cn(
            "flex h-full min-w-0 flex-1 items-center rounded-md text-left outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50",
            picked && "font-medium"
          )}
        >
          <MiddleTruncate text={repo.name} />
        </button>
        <span className="flex max-w-1/2 min-w-0">{branchOf(repo)}</span>
        {/* A fixed width, so the branches stay in line. The pill is that of the Changes and Stash counts. */}
        <span className="flex w-7 shrink-0 justify-end">
          {repo.files > 0 && (
            <span title="Changed files" className={PILL}>
              {repo.files}
              {repo.truncated ? "+" : ""}
            </span>
          )}
        </span>
      </li>
    )
  }
  return (
    <ul aria-label="Repositories" className={cn("flex max-h-48 w-full flex-col overflow-y-auto", MAIN)}>
      {changed.map(row)}
      {unchanged.length > 0 && (
        <li className="shrink-0">
          <button
            type="button"
            aria-expanded={showUnchanged}
            onClick={() => onShowUnchanged(!showUnchanged)}
            className={cn("flex h-7 w-full items-center rounded-md text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50", ROW, GAP)}
          >
            <ChevronRightIcon className={cn("shrink-0", MARK, showUnchanged && "rotate-90")} aria-hidden />
            {unchanged.length} unchanged
          </button>
        </li>
      )}
      {showUnchanged && unchanged.map(row)}
    </ul>
  )
}
