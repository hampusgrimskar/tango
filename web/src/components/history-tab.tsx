import { useEffect, useState } from "react"
import { XIcon } from "lucide-react"

import { CommitGraph, ROW_HEIGHT } from "@/components/commit-graph"
import { CommitView } from "@/components/commit-view"
import { GitCheckbox } from "@/components/git-checkbox"
import { EDGE, GAP, LIST, MAIN, ROW, SMALL } from "@/components/git-layout"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import type {
  ChangesInfo,
  CommitRef,
  CommitFilesInfo,
  CommitSummary,
  LogInfo,
} from "@/lib/agent"
import { cn } from "@/lib/utils"

export interface HistoryProps {
  log: LogInfo | null
  /** The files of the commit last asked for (may be of another commit than the selected one). */
  files: CommitFilesInfo | null
  /** The current branch: the list is read again when it changes. */
  branch: string | null
  onRequestLog: (all: boolean) => void
  onRequestCommit: (hash: string) => void
  /** Opens a file's diff in the viewer. */
  onOpenFile: (hash: string, path: string) => void
  /** The commit file shown in a tab now, if any. */
  shown: { hash: string; path: string } | null
}

/** Branch, tag and HEAD labels of a commit; all of them, in full, on hover. */
function Refs({ refs }: { refs: CommitRef[] }) {
  if (refs.length === 0) return null
  const shown = refs.slice(0, 2)
  return (
    <Tooltip>
      <TooltipTrigger
        delay={300}
        render={<span className="flex shrink-0 gap-1" />}
      >
        {shown.map((r) => (
          <span
            key={`${r.kind}:${r.name}`}
            className={cn(
              "max-w-28 truncate rounded px-1 font-mono",
              SMALL,
              REF_STYLE[r.kind]
            )}
          >
            {r.name}
          </span>
        ))}
        {refs.length > shown.length && (
          <span className={cn("font-mono text-muted-foreground", SMALL)}>
            +{refs.length - shown.length}
          </span>
        )}
      </TooltipTrigger>
      <TooltipContent side="bottom" align="start" className="max-w-md">
        <ul className="flex flex-col gap-0.5">
          {refs.map((r) => (
            <li key={`${r.kind}:${r.name}`} className="flex items-baseline gap-2">
              <span className="w-12 shrink-0 opacity-70">{REF_KIND[r.kind]}</span>
              <span className="font-mono break-all">{r.name}</span>
            </li>
          ))}
        </ul>
      </TooltipContent>
    </Tooltip>
  )
}

const REF_STYLE: Record<CommitRef["kind"], string> = {
  head: "bg-foreground text-background plain:bg-tg-accent-bg plain:text-foreground",
  tag: "border border-tg-field-border text-tg-text-2",
  remote: "bg-muted text-muted-foreground",
  branch: "bg-tg-pill text-tg-text-2",
}
const REF_KIND: Record<CommitRef["kind"], string> = {
  head: "Current",
  tag: "Tag",
  remote: "Remote",
  branch: "Branch",
}

export const formatTime = (seconds: number) =>
  new Date(seconds * 1000).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  })

/** One commit of the list: its piece of the graph, refs, subject, short hash, author and time. */
function CommitRow({
  commit,
  width,
}: {
  commit: CommitSummary
  width: number
}) {
  return (
    <>
      <CommitGraph
        row={commit.graph}
        width={width}
        merge={commit.parents.length > 1}
      />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-center gap-1.5">
          <Refs refs={commit.refs} />
          <span className="truncate text-foreground">
            {commit.subject}
          </span>
        </span>
        <span className={cn("truncate text-muted-foreground", SMALL)}>
          <span className="font-mono">{commit.short}</span> · {commit.author} ·{" "}
          {formatTime(commit.time)}
        </span>
      </span>
    </>
  )
}

/**
 * The commits of the current branch (or of all branches) as a graph. A click on one replaces the
 * graph with that commit: its row, its full message, and its files and diffs. Close goes back to
 * the graph, scrolled where it was.
 */
export function HistoryTab({
  log,
  files,
  branch,
  changes,
  onRequestLog,
  onRequestCommit,
  onOpenFile,
  shown,
}: HistoryProps & { changes: ChangesInfo }) {
  const [hash, setHash] = useState<string | null>(null)
  // Every branch and tag, or only what the current branch reaches.
  const [all, setAll] = useState(true)

  // Read again when the branch changes or files change (the agent may have committed).
  useEffect(() => {
    onRequestLog(all)
  }, [all, branch, changes, onRequestLog])

  const commit = log?.commits.find((c) => c.hash === hash) ?? null

  if (!log) return <p className={cn("py-3 text-muted-foreground", EDGE)}>Loading…</p>
  if (log.error) {
    return (
      <p role="alert" className={cn("py-3 text-destructive", EDGE)}>
        {log.error}
      </p>
    )
  }
  if (log.commits.length === 0) {
    return <p className={cn("py-3 text-muted-foreground", EDGE)}>No commits yet.</p>
  }

  // The full message arrives with the commit's files.
  const message = commit && files?.hash === commit.hash ? files.message : null

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* The graph stays mounted while a commit is open, so it keeps its scroll position. */}
      <div className={cn("flex min-h-0 flex-1 flex-col", commit && "hidden")}>
        <label className={cn("flex min-h-6 cursor-pointer items-center border-b py-1 text-muted-foreground plain:border-b-0", EDGE, GAP)}>
          <GitCheckbox
            bare
            checked={all}
            onChange={(event) => setAll(event.target.checked)}
          />
          All branches and tags
        </label>
        <ul aria-label="Commits" className={cn("min-h-0 flex-1 overflow-y-auto py-1", LIST)}>
          {log.commits.map((c) => (
            <li key={c.hash}>
              <button
                type="button"
                onClick={() => setHash(c.hash)}
                style={{ height: ROW_HEIGHT }}
                className={cn("flex w-full min-w-0 items-center rounded-md text-left outline-none hover:bg-tg-side-hover focus-visible:ring-2 focus-visible:ring-ring/50", ROW, GAP)}
              >
                <CommitRow commit={c} width={log.width} />
              </button>
            </li>
          ))}
          {log.truncated && (
            <li className={cn("py-1 text-muted-foreground", ROW)}>
              Only the latest {log.commits.length} commits are listed.
            </li>
          )}
        </ul>
      </div>
      {commit && (
        <>
          <div className={cn("shrink-0 border-b py-1", LIST)}>
            <div
              style={{ height: ROW_HEIGHT }}
              className={cn("flex min-w-0 items-center rounded-md bg-tg-side-selected", ROW, GAP)}
            >
              <CommitRow commit={commit} width={log.width} />
              <Button
                variant="ghost"
                size="icon-sm"
                className="-mr-1.5"
                aria-label="Close the commit and show the graph"
                title="Back to the graph"
                onClick={() => setHash(null)}
              >
                <XIcon />
              </Button>
            </div>
            <div className={cn("max-h-40 overflow-y-auto pt-2 pb-1", ROW)}>
              {message === null ? (
                <p className="text-muted-foreground">Loading…</p>
              ) : (
                <p className={cn("break-words whitespace-pre-wrap", MAIN)}>
                  {message || commit.subject}
                </p>
              )}
              <p className={cn("mt-1 font-mono break-all text-muted-foreground", SMALL)}>
                {commit.hash}
              </p>
            </div>
          </div>
          <CommitView
            hash={commit.hash}
            hint="Choose a commit to see what it changed."
            files={files}
            onRequestCommit={onRequestCommit}
            onOpenFile={onOpenFile}
            shown={shown?.hash === commit.hash ? shown.path : null}
          />
        </>
      )}
    </div>
  )
}
