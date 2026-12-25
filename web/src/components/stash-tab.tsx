import { useEffect, useState } from "react"

import { CommitView } from "@/components/commit-view"
import { EDGE, LIST, ROW, SMALL } from "@/components/git-layout"
import { formatTime } from "@/components/history-tab"
import { Button } from "@/components/ui/button"
import type {
  CommitFilesInfo,
  StashInfo,
  StashResultInfo,
  StashesInfo,
} from "@/lib/agent"
import { cn } from "@/lib/utils"

export interface StashProps {
  onRequestStashes: () => void
  stashes: StashesInfo | null
  result: StashResultInfo
  files: CommitFilesInfo | null
  onRequestCommit: (hash: string) => void
  /** Opens a file's diff in the viewer. */
  onOpenFile: (hash: string, path: string) => void
  /** The commit file shown in a tab now, if any. */
  shown: { hash: string; path: string } | null
  onAction: (action: "apply" | "pop" | "drop", stash: StashInfo) => void
  onClearResult: () => void
}

/** The stashes of the repository: pick one to see its files and diffs, apply / pop / drop it. */
export function StashTab({
  stashes,
  result,
  files,
  locked,
  onRequestCommit,
  onOpenFile,
  shown,
  onAction,
  onClearResult,
}: StashProps & { locked: boolean }) {
  const [hash, setHash] = useState<string | null>(null)
  // Dropping asks once more: a dropped stash is hard to get back.
  const [confirmDrop, setConfirmDrop] = useState<string | null>(null)

  // A success fades away; an error stays.
  useEffect(() => {
    if (result.status !== "done") return
    const timer = setTimeout(onClearResult, 6000)
    return () => clearTimeout(timer)
  }, [result, onClearResult])

  const selected = stashes?.stashes.find((s) => s.hash === hash) ?? null
  const working = result.status === "working"

  if (!stashes) return <p className={cn("py-3 text-muted-foreground", EDGE)}>Loading…</p>
  if (stashes.error) {
    return (
      <p role="alert" className={cn("py-3 text-destructive", EDGE)}>
        {stashes.error}
      </p>
    )
  }

  const note =
    result.status === "done" || result.status === "error" ? (
      <p
        role={result.status === "error" ? "alert" : "status"}
        className={cn(
          "max-h-28 overflow-auto border-b py-1 whitespace-pre-wrap",
          EDGE,
          result.status === "error"
            ? "text-destructive"
            : "text-muted-foreground"
        )}
      >
        {result.status === "error" ? `${result.action} failed: ` : ""}
        {result.text}
      </p>
    ) : null

  if (stashes.stashes.length === 0) {
    return (
      <>
        {note}
        <p className={cn("py-3 text-muted-foreground", EDGE)}>
          Nothing is stashed. Tick files in Changes and use Stash to put them
          aside.
        </p>
      </>
    )
  }

  return (
    <>
      {note}
      <ul
        aria-label="Stashes"
        className={cn("shrink-0 border-b py-1", LIST)}
      >
        {stashes.stashes.map((s) => {
          const isSelected = s.hash === selected?.hash
          return (
            <li key={s.hash}>
              <button
                type="button"
                aria-current={isSelected ? "true" : undefined}
                onClick={() => {
                  setHash(s.hash)
                  setConfirmDrop(null)
                }}
                className={cn(
                  "flex w-full min-w-0 flex-col rounded-md py-1 text-left outline-none hover:bg-tg-side-hover focus-visible:ring-2 focus-visible:ring-ring/50",
                  ROW,
                  isSelected && "bg-tg-side-selected"
                )}
              >
                <span className="truncate text-foreground">
                  {s.message}
                </span>
                <span className={cn("truncate text-muted-foreground", SMALL)}>
                  {s.branch ? `${s.branch} · ` : ""}
                  {formatTime(s.time)}
                </span>
              </button>
              {isSelected && (
                <div className={cn("flex gap-1 pt-1 pb-1.5 [&>button]:font-normal", ROW)}>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={locked || working}
                    title="Put the changes back and keep the stash"
                    onClick={() => onAction("apply", s)}
                  >
                    Apply
                  </Button>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={locked || working}
                    title="Put the changes back and remove the stash"
                    onClick={() => onAction("pop", s)}
                  >
                    Pop
                  </Button>
                  {confirmDrop === s.hash ? (
                    <Button
                      size="xs"
                      variant="destructive"
                      disabled={locked || working}
                      onClick={() => {
                        setConfirmDrop(null)
                        onAction("drop", s)
                      }}
                    >
                      Really drop?
                    </Button>
                  ) : (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={locked || working}
                      title="Remove the stash without applying it"
                      onClick={() => setConfirmDrop(s.hash)}
                    >
                      Drop
                    </Button>
                  )}
                </div>
              )}
            </li>
          )
        })}
      </ul>
      <CommitView
        hash={selected?.hash ?? null}
        hint="Choose a stash to see what it holds."
        files={files}
        onRequestCommit={onRequestCommit}
        onOpenFile={onOpenFile}
        shown={shown && selected && shown.hash === selected.hash ? shown.path : null}
      />
    </>
  )
}
