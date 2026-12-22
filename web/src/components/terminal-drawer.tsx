import { ChevronDownIcon, FolderIcon, GitBranchIcon, PlusIcon, XIcon } from "lucide-react"
import { useEffect, useRef, useState } from "react"

import { MiddleTruncate } from "@/components/middle-truncate"
import { TerminalPanel } from "@/components/terminal-panel"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import type { TerminalPlace } from "@/lib/terminal-places"
import { cn } from "@/lib/utils"
import type { TerminalInfo } from "@/lib/views"

const iconButton =
  "flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none transition-colors hover:bg-muted/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"

/** A repository or a folder; amber when it is not a worktree Tango made for the session. */
function PlaceIcon({ place }: { place: TerminalPlace }) {
  const Icon = place.repo ? GitBranchIcon : FolderIcon
  return <Icon className={cn("size-3.5 shrink-0", place.original ? "text-tg-attention-text!" : "text-muted-foreground")} aria-hidden />
}

function PlaceItem({ place, onOpen }: { place: TerminalPlace; onOpen: (place: TerminalPlace) => void }) {
  return (
    <DropdownMenuItem title={place.path} onClick={() => onOpen(place)} className={cn("gap-2", place.nested && "pl-5")}>
      <PlaceIcon place={place} />
      <MiddleTruncate text={place.name} />
      {place.detail && (
        <span className={cn("ml-auto max-w-48 shrink-0 truncate pl-6 text-xs", place.original ? "text-tg-attention-text!" : "text-muted-foreground")}>
          {place.detail}
        </span>
      )}
    </DropdownMenuItem>
  )
}

/**
 * The terminals under the chat: a row with a tab per terminal of the open session, named after its
 * folder, then the "+" for a new one (it asks where if there is a choice); below, the chosen terminal. The terminals of every session
 * stay mounted (`all`), also while the drawer is closed: their shells run on.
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
  places,
  onRequestFolders,
}: {
  open: boolean
  terminals: TerminalInfo[]
  all: TerminalInfo[]
  active: string | null
  onSelect: (id: string) => void
  /** Ends its shell. */
  onClose: (id: string) => void
  /** Without a place: in `places.start`. */
  onNew: (place?: TerminalPlace) => void
  onHide: () => void
  /** Where a new terminal can start; null until the server has sent the session's folders. */
  places: { places: TerminalPlace[]; mains: TerminalPlace[]; start: TerminalPlace } | null
  /** Asks for the folders again: a branch may have changed, or a repository been cloned. */
  onRequestFolders: () => void
}) {
  // The chosen tab stays in view, also when the row gets narrower: with many of them it scrolls.
  const tabs = useRef<HTMLUListElement>(null)
  useEffect(() => {
    const row = tabs.current
    if (!open || !row) return
    const show = () => row.querySelector("[aria-current]")?.parentElement?.scrollIntoView({ block: "nearest", inline: "nearest" })
    show()
    const observer = new ResizeObserver(show)
    observer.observe(row)
    return () => observer.disconnect()
  }, [open, active])
  // The menu stays where it opened: the tab a pick adds moves the "+" while the menu fades out.
  const plus = useRef<HTMLButtonElement>(null)
  const [menuAt, setMenuAt] = useState<DOMRect | null>(null)
  const choice = places !== null && places.places.length + places.mains.length > 1
  return (
    <section aria-label="Terminals" data-terminals className={cn("flex h-full min-w-0 flex-col", !open && "hidden")}>
      <header className="flex h-8 shrink-0 items-center gap-1 px-2">
        <ul ref={tabs} aria-label="Open terminals" className="flex min-w-0 items-center gap-0.5 overflow-x-auto">
          {terminals.map((terminal, index) => {
            // The list has its branch of now; without it (not sent yet, unlinked) the one it started with.
            const path = terminal.place?.path
            const place = [...(places?.places ?? []), ...(places?.mains ?? [])].find((p) => p.path === path) ?? terminal.place
            // The second one in the same folder is "name (2)".
            const same = terminals.slice(0, index).filter((t) => t.place?.path === path).length
            const count = same > 0 ? ` (${same + 1})` : ""
            const name = `${place?.name ?? "Terminal"}${count}`
            const selected = terminal.id === active
            return (
              <li
                key={terminal.id}
                className={cn(
                  "group flex h-6 shrink-0 items-center rounded-md text-xs",
                  selected ? "bg-tg-row-active text-foreground" : "text-muted-foreground hover:text-foreground"
                )}
              >
                <button
                  type="button"
                  aria-current={selected ? "true" : undefined}
                  title={path || undefined}
                  onClick={() => onSelect(terminal.id)}
                  className="flex items-center gap-1.5 rounded-md py-1 pr-1 pl-2 outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                >
                  {place && <PlaceIcon place={place} />}
                  <MiddleTruncate text={place?.name ?? "Terminal"} className="max-w-52 font-medium" />
                  {count && <span className="-ml-1 shrink-0 whitespace-pre">{count}</span>}
                  {place?.note && (
                    <span className={cn("max-w-40 truncate", place.original ? "text-tg-attention-text" : "text-muted-foreground")}>{place.note}</span>
                  )}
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
        {!choice ? (
          <button type="button" aria-label="New terminal" title="New terminal" onClick={() => onNew()} className={iconButton}>
            <PlusIcon className="size-3.5" aria-hidden />
          </button>
        ) : (
          <DropdownMenu
            onOpenChange={(opened) => {
              if (!opened) return
              setMenuAt(plus.current?.getBoundingClientRect() ?? null)
              onRequestFolders()
            }}
          >
            <DropdownMenuTrigger ref={plus} aria-label="New terminal" title="New terminal" className={cn(iconButton, "aria-expanded:bg-muted aria-expanded:text-foreground")}>
              <PlusIcon className="size-3.5" aria-hidden />
            </DropdownMenuTrigger>
            <DropdownMenuContent anchor={menuAt ? { getBoundingClientRect: () => menuAt } : undefined} className="w-auto max-w-md min-w-64">
              <DropdownMenuGroup>
                <DropdownMenuLabel>Open terminal in</DropdownMenuLabel>
                {places.places.map((place) => (
                  <PlaceItem key={place.path} place={place} onOpen={onNew} />
                ))}
              </DropdownMenuGroup>
              {places.mains.length > 0 && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuSub>
                    <DropdownMenuSubTrigger>Main checkouts</DropdownMenuSubTrigger>
                    <DropdownMenuSubContent className="max-w-md min-w-56">
                      {places.mains.map((place) => (
                        <PlaceItem key={place.path} place={place} onOpen={onNew} />
                      ))}
                    </DropdownMenuSubContent>
                  </DropdownMenuSub>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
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
      <div className="min-h-0 flex-1 bg-tg-term-bg">
        {all.map(({ id, place }) => {
          const visible = open && id === active
          return (
            <div key={id} className={cn("h-full", !visible && "hidden")}>
              {place && <TerminalPanel cwd={place.path} visible={visible} />}
            </div>
          )
        })}
      </div>
    </section>
  )
}
