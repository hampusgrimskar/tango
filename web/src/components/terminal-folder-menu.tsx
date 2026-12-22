import { useEffect, useRef, type KeyboardEvent } from "react"
import { FolderGit2Icon, FolderIcon, GitBranchIcon } from "lucide-react"

import type { ProjectFolder } from "@/lib/agent"
import { folderName } from "@/lib/views"
import { cn } from "@/lib/utils"

/** A folder or repository: its icon, its name, and its branch when it is a worktree. */
export function FolderLabel({ place }: { place: ProjectFolder }) {
  const Icon = place.repo ? FolderGit2Icon : FolderIcon
  return (
    <>
      <Icon className="size-3.5 shrink-0 opacity-60" aria-hidden />
      <span className="max-w-48 shrink-0 truncate">{folderName(place)}</span>
      {place.worktree && (
        <span className="flex min-w-0 items-center gap-1 text-xs opacity-60">
          <GitBranchIcon className="size-3 shrink-0" aria-hidden />
          <span className="max-w-40 truncate">{place.branch ?? "No commit"}</span>
        </span>
      )}
    </>
  )
}

/**
 * A new terminal before its shell starts: asks which of the session's folders and repositories to
 * start it in. The first one, where the agent works, has the focus. With one folder, or when it
 * need not `ask`, it starts at once.
 */
export function TerminalFolderMenu({
  folders,
  start,
  ask,
  visible,
  connected,
  onRequest,
  onPick,
  onCancel,
}: {
  /** The open session's folders, sent by the server when it opened; null until then. */
  folders: ProjectFolder[] | null
  /** The folder to start in without asking. */
  start: ProjectFolder | null
  ask: boolean
  visible: boolean
  connected: boolean
  /** Asks for the list again: a branch may have changed, or a repository been cloned. */
  onRequest: () => void
  onPick: (place: ProjectFolder) => void
  onCancel: () => void
}) {
  const root = useRef<HTMLDivElement>(null)
  // Hidden, it may be of another session than the one on screen.
  const rows = visible ? folders : null

  useEffect(() => {
    if (visible && connected) onRequest()
  }, [visible, connected, onRequest])

  const only = rows && (rows.length === 1 ? rows[0] : ask ? null : start)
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
      {ask && rows !== null && rows.length > 1 && (
        <>
          <p className="px-2 pt-1 pb-1.5 text-xs text-tg-term-text/60">Start the terminal in</p>
          <div role="menu" aria-label="Start the terminal in" className="flex max-w-xl flex-col">
            {rows.map((row, index) => (
              <button
                key={`${row.folder}\n${row.path}`}
                type="button"
                role="menuitem"
                tabIndex={index === 0 ? 0 : -1}
                title={row.path}
                onClick={() => onPick(row)}
                // One highlight for the mouse and the keys.
                onMouseMove={(event) => event.currentTarget.focus()}
                className={cn(
                  "flex h-7 min-w-0 shrink-0 items-center gap-2 rounded-md px-2 text-left outline-none focus:bg-tg-term-text/10",
                  row.nested && "pl-6"
                )}
              >
                <FolderLabel place={row} />
                {index === 0 && <span className="ml-auto shrink-0 text-xs text-tg-term-text/60">Agent's folder</span>}
              </button>
            ))}
          </div>
          <p className="px-2 pt-1.5 text-xs text-tg-term-text/60">Enter to start, Esc to cancel</p>
        </>
      )}
    </div>
  )
}
