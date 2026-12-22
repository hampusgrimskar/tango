import { ChevronDownIcon, PlusIcon, XIcon } from "lucide-react"

import { TerminalFolderMenu } from "@/components/terminal-folder-menu"
import { TerminalPanel } from "@/components/terminal-panel"
import type { ProjectFolder } from "@/lib/agent"
import type { TerminalInfo } from "@/lib/views"
import { cn } from "@/lib/utils"

const iconButton =
  "flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none transition-colors hover:bg-muted/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"

/**
 * The terminals under the chat: a row with one name per terminal of the open session, and the
 * chosen one below. The terminals of every session stay mounted (`all`), also while the drawer is
 * closed: their shells run on.
 */
export function TerminalDrawer({
  open,
  terminals,
  all,
  active,
  onSelect,
  onClose,
  onNew,
  onHide,
  folders,
  connected,
  onRequestFolders,
  onPickFolder,
}: {
  open: boolean
  terminals: TerminalInfo[]
  all: TerminalInfo[]
  active: string | null
  onSelect: (id: string) => void
  /** Ends its shell. */
  onClose: (id: string) => void
  onNew: () => void
  onHide: () => void
  /** For a new terminal's menu (TerminalFolderMenu). */
  folders: ProjectFolder[] | null
  connected: boolean
  onRequestFolders: () => void
  onPickFolder: (id: string, path: string) => void
}) {
  return (
    <section aria-label="Terminals" data-terminals className={cn("flex h-full min-w-0 flex-col", !open && "hidden")}>
      <header className="flex h-8 shrink-0 items-center gap-1 px-2">
        <ul aria-label="Open terminals" className="flex min-w-0 items-center gap-0.5 overflow-x-auto">
          {terminals.map((terminal, index) => {
            const name = `Terminal ${index + 1}`
            const selected = terminal.id === active
            return (
              <li
                key={terminal.id}
                className={cn(
                  "group flex h-6 shrink-0 items-center rounded-md text-xs",
                  selected ? "text-foreground" : "text-muted-foreground hover:text-foreground",
                  selected && terminals.length > 1 && "bg-tg-row-active"
                )}
              >
                <button
                  type="button"
                  aria-current={selected ? "true" : undefined}
                  title={terminal.cwd ?? "Pick a folder"}
                  onClick={() => onSelect(terminal.id)}
                  className="rounded-md py-1 pr-1 pl-2 outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                >
                  {name}
                </button>
                <button
                  type="button"
                  aria-label={`Close ${name}`}
                  title="Close (ends the shell)"
                  onClick={() => onClose(terminal.id)}
                  className="mr-0.5 flex size-5 items-center justify-center rounded opacity-60 outline-none hover:bg-foreground/10 hover:opacity-100 focus-visible:ring-2 focus-visible:ring-ring/50"
                >
                  <XIcon className="size-3" aria-hidden />
                </button>
              </li>
            )
          })}
        </ul>
        <button type="button" aria-label="New terminal" title="New terminal" onClick={onNew} className={iconButton}>
          <PlusIcon className="size-3.5" aria-hidden />
        </button>
        <button
          type="button"
          aria-label="Hide terminals"
          title="Hide (the shells keep running)"
          onClick={onHide}
          className={cn(iconButton, "ml-auto")}
        >
          <ChevronDownIcon className="size-4" aria-hidden />
        </button>
      </header>
      <div className="min-h-0 flex-1">
        {all.map((terminal) => {
          const visible = open && terminal.id === active
          return (
            <div key={terminal.id} className={cn("h-full", !visible && "hidden")}>
              {terminal.cwd !== null ? (
                <TerminalPanel cwd={terminal.cwd} visible={visible} />
              ) : (
                <TerminalFolderMenu
                  folders={folders}
                  visible={visible}
                  connected={connected}
                  onRequest={onRequestFolders}
                  onPick={(path) => onPickFolder(terminal.id, path)}
                  onCancel={() => onClose(terminal.id)}
                />
              )}
            </div>
          )
        })}
      </div>
    </section>
  )
}
