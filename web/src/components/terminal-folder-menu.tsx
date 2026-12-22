import { useEffect, useRef, useState, type KeyboardEvent } from "react"
import { FolderGit2Icon, FolderIcon, GitBranchIcon } from "lucide-react"

import type { ProjectFolder } from "@/lib/agent"
import { cn } from "@/lib/utils"

/**
 * A new terminal before its shell starts: asks which of the session's folders and repositories to
 * start it in. The first one, where the agent works, has the focus. With one folder it starts there
 * without asking.
 */
export function TerminalFolderMenu({
  folders,
  visible,
  connected,
  onRequest,
  onPick,
  onCancel,
}: {
  /** The server's last list of the open session's folders; may still be another session's. */
  folders: ProjectFolder[] | null
  visible: boolean
  connected: boolean
  /** Asks the server for the list again. */
  onRequest: () => void
  onPick: (path: string) => void
  onCancel: () => void
}) {
  const root = useRef<HTMLDivElement>(null)
  // The list the server had sent before this one asked: it may be of another session with the same
  // folder and other worktrees, so only the answer counts.
  const [before, setBefore] = useState(folders)
  const [rows, setRows] = useState<ProjectFolder[] | null>(null)
  if (visible && folders !== null && folders !== before) {
    setBefore(folders)
    setRows(folders)
  }

  useEffect(() => {
    if (visible && connected) onRequest()
  }, [visible, connected, onRequest])

  const only = visible && rows?.length === 1 ? rows[0].path : null
  const pickRef = useRef(onPick)
  useEffect(() => {
    pickRef.current = onPick
  })
  useEffect(() => {
    if (only !== null) pickRef.current(only)
  }, [only])

  const ready = rows !== null
  useEffect(() => {
    if (!visible) return
    const first = root.current?.querySelector<HTMLElement>("[role=menuitem]")
    ;(first ?? root.current)?.focus()
  }, [visible, ready])

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault()
      onCancel()
      return
    }
    const items = [...(root.current?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? [])]
    const at = items.indexOf(document.activeElement as HTMLElement)
    const next = {
      ArrowDown: (at + 1) % items.length,
      ArrowUp: (Math.max(at, 0) - 1 + items.length) % items.length,
      Home: 0,
      End: items.length - 1,
    }[event.key]
    if (next === undefined || items.length === 0) return
    event.preventDefault()
    items[next].focus()
  }

  return (
    <div ref={root} tabIndex={-1} onKeyDown={onKeyDown} className="h-full overflow-y-auto bg-tg-term-bg p-2 text-sm text-tg-term-text outline-none">
      {rows !== null && rows.length > 1 && (
        <>
          <p className="px-2 pt-1 pb-1.5 text-xs text-tg-term-text/60">Start the terminal in</p>
          <div role="menu" aria-label="Start the terminal in" className="flex max-w-xl flex-col">
            {rows.map((row, index) => {
              const Icon = row.repo ? FolderGit2Icon : FolderIcon
              const path = row.nested ? row.path : row.folder
              return (
                <button
                  key={`${row.folder}\n${row.path}`}
                  type="button"
                  role="menuitem"
                  tabIndex={index === 0 ? 0 : -1}
                  title={row.path}
                  onClick={() => onPick(row.path)}
                  // One highlight for the mouse and the keys.
                  onMouseMove={(event) => event.currentTarget.focus()}
                  className={cn(
                    "flex h-7 min-w-0 shrink-0 items-center gap-2 rounded-md px-2 text-left outline-none focus:bg-tg-term-text/10",
                    row.nested && "pl-6"
                  )}
                >
                  <Icon className="size-4 shrink-0 opacity-60" aria-hidden />
                  <span className="truncate">{path.split("/").filter(Boolean).pop() || path}</span>
                  {row.repo && (
                    <span className="flex min-w-0 items-center gap-1 text-xs text-tg-term-text/60">
                      <GitBranchIcon className="size-3 shrink-0" aria-hidden />
                      <span className="truncate">{row.branch ?? "No commit"}</span>
                      {row.worktree && <span className="shrink-0">· worktree</span>}
                    </span>
                  )}
                  {index === 0 && <span className="ml-auto shrink-0 text-xs text-tg-term-text/60">Agent's folder</span>}
                </button>
              )
            })}
          </div>
          <p className="px-2 pt-1.5 text-xs text-tg-term-text/60">Enter to start, Esc to cancel</p>
        </>
      )}
    </div>
  )
}
