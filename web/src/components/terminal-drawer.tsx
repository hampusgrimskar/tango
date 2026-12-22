import { CheckIcon, ChevronDownIcon, PlusIcon, XIcon } from "lucide-react"

import { FolderLabel, TerminalFolderMenu } from "@/components/terminal-folder-menu"
import { TerminalPanel } from "@/components/terminal-panel"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import type { ProjectFolder } from "@/lib/agent"
import { folderName, type TerminalInfo } from "@/lib/views"
import { cn } from "@/lib/utils"

const iconButton =
  "flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none transition-colors hover:bg-muted/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"

/** The small buttons in a terminal's tab. */
const tabButton =
  "flex size-5 shrink-0 items-center justify-center rounded opacity-60 outline-none hover:bg-foreground/10 hover:opacity-100 focus-visible:ring-2 focus-visible:ring-ring/50 aria-expanded:bg-foreground/10 aria-expanded:opacity-100"

/**
 * The terminals under the chat: a row with a tab per terminal of the open session, named after its
 * folder (which can be changed there), and the chosen one below. The terminals of every session stay mounted (`all`), also while the drawer is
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
  startFolder,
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
  /** The open session's folders; null until the server sent them. */
  folders: ProjectFolder[] | null
  /** Where the first terminal starts. */
  startFolder: ProjectFolder | null
  connected: boolean
  onRequestFolders: () => void
  onPickFolder: (id: string, place: ProjectFolder) => void
}) {
  return (
    <section aria-label="Terminals" data-terminals className={cn("flex h-full min-w-0 flex-col", !open && "hidden")}>
      <header className="flex h-8 shrink-0 items-center gap-1 px-2">
        <ul aria-label="Open terminals" className="flex min-w-0 items-center gap-0.5 overflow-x-auto">
          {terminals.map((terminal, index) => {
            // The list has its branch of now; without it (not sent yet, unlinked) the one it started with.
            const place = folders?.find((f) => f.path === terminal.cwd) ?? terminal.place
            // The second one in the same folder is "name (2)".
            const same = terminals.slice(0, index).filter((t) => t.cwd === terminal.cwd).length
            const name = `${place ? folderName(place) : "Terminal"}${same > 0 ? ` (${same + 1})` : ""}`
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
                  className="flex items-center gap-1.5 rounded-md py-1 pr-1 pl-2 outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                >
                  {place ? <FolderLabel place={place} /> : terminal.cwd === null ? "New terminal" : "Terminal"}
                  {same > 0 && terminal.cwd !== null && <span className="opacity-60">({same + 1})</span>}
                </button>
                {terminal.cwd !== null && folders !== null && folders.length > 1 && (
                  <DropdownMenu onOpenChange={(opened) => opened && onRequestFolders()}>
                    <DropdownMenuTrigger
                      aria-label={`Change the folder of ${name}`}
                      title="Open another folder here"
                      className={tabButton}
                    >
                      <ChevronDownIcon className="size-3" aria-hidden />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent className="w-auto min-w-56 max-w-md">
                      <DropdownMenuGroup>
                        {/* The shell it has ends, with what runs in it. */}
                        <DropdownMenuLabel>Restart the shell in</DropdownMenuLabel>
                        {folders.map((folder) => (
                          <DropdownMenuItem
                            key={`${folder.folder}\n${folder.path}`}
                            title={folder.path}
                            className={cn(folder.nested && "pl-5")}
                            onClick={() => folder.path !== terminal.cwd && onPickFolder(terminal.id, folder)}
                          >
                            <FolderLabel place={folder} />
                            {folder.path === terminal.cwd && <CheckIcon className="ml-auto" aria-label="Open now" />}
                          </DropdownMenuItem>
                        ))}
                      </DropdownMenuGroup>
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
                <button type="button" aria-label={`Close ${name}`} title="Close (ends the shell)" onClick={() => onClose(terminal.id)} className={cn(tabButton, "mr-0.5")}>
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
                <TerminalPanel key={terminal.cwd} cwd={terminal.cwd} visible={visible} />
              ) : (
                <TerminalFolderMenu
                  folders={folders}
                  start={startFolder}
                  ask={terminal.ask}
                  visible={visible}
                  connected={connected}
                  onRequest={onRequestFolders}
                  onPick={(place) => onPickFolder(terminal.id, place)}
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
