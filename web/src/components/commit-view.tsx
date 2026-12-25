import { useEffect } from "react"

import { STATUS } from "@/components/change-status"
import { EDGE, GAP, LIST, MAIN, MARK_COLUMN, ROW, SMALL } from "@/components/git-layout"
import type { CommitFilesInfo } from "@/lib/agent"
import { cn } from "@/lib/utils"

interface CommitViewProps {
  /** The commit (or stash commit) to show; null: nothing chosen. */
  hash: string | null
  /** What to say while nothing is chosen. */
  hint: string
  /** The files of the commit last asked for (may be of another commit than `hash`). */
  files: CommitFilesInfo | null
  onRequestCommit: (hash: string) => void
  /** Opens a file's diff in the viewer. */
  onOpenFile: (hash: string, path: string) => void
  /** The file of this commit shown in a tab now, if any. */
  shown: string | null
}

/** The files a commit changed; a click opens a file's diff in a tab. */
export function CommitView({ hash, hint, files, onRequestCommit, onOpenFile, shown }: CommitViewProps) {
  useEffect(() => {
    if (hash) onRequestCommit(hash)
  }, [hash, onRequestCommit])

  const shownFiles = hash && files?.hash === hash ? files : null
  if (!hash) return <p className={cn("py-3 text-muted-foreground", EDGE, MAIN)}>{hint}</p>
  if (!shownFiles) return <p className={cn("py-3 text-muted-foreground", EDGE, MAIN)}>Loading…</p>
  if (shownFiles.error) {
    return (
      <p role="alert" className={cn("py-3 text-destructive", EDGE, MAIN)}>
        {shownFiles.error}
      </p>
    )
  }
  if (shownFiles.files.length === 0) {
    return <p className={cn("py-3 text-muted-foreground", EDGE, MAIN)}>No files changed.</p>
  }
  return (
    <ul aria-label="Files" className={cn("py-1", LIST, MAIN)}>
      {shownFiles.files.map((f) => {
        const status = STATUS[f.status]
        const slash = f.path.lastIndexOf("/")
        const selected = f.path === shown
        return (
          <li key={f.path}>
            <button
              type="button"
              title={`${status.label}: ${f.path}`}
              aria-current={selected ? "true" : undefined}
              onClick={() => onOpenFile(hash, f.path)}
              className={cn(
                "flex w-full min-w-0 items-center rounded-md py-1 text-left outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50",
                ROW,
                GAP,
                selected && "bg-muted"
              )}
            >
              <span className={cn("shrink-0 text-center font-mono", MARK_COLUMN, SMALL, f.status === "M" ? "text-muted-foreground" : status.className)}>
                {status.letter}
              </span>
              <span className="min-w-0 flex-1 truncate">
                <span className="text-foreground">{f.path.slice(slash + 1)}</span>
                {slash >= 0 && <span className={cn("ml-2 text-muted-foreground", SMALL)}>{f.path.slice(0, slash)}</span>}
              </span>
              <span className={cn("shrink-0 font-mono", SMALL)}>
                {f.added === null ? (
                  <span className="text-muted-foreground">binary</span>
                ) : (
                  <>
                    {f.added > 0 && <span className="text-tg-diff-add">+{f.added}</span>}
                    {f.added > 0 && f.removed ? " " : ""}
                    {f.removed ? <span className="text-tg-diff-del">−{f.removed}</span> : null}
                  </>
                )}
              </span>
            </button>
          </li>
        )
      })}
      {shownFiles.truncated && <li className={cn("py-1 text-muted-foreground", ROW)}>Only the first files are listed.</li>}
    </ul>
  )
}
