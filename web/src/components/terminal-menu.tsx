import { ChevronRightIcon, FolderIcon, GitBranchIcon, SquareTerminalIcon } from "lucide-react"
import { useEffect, useRef, useState } from "react"

import { MiddleTruncate } from "@/components/middle-truncate"
import {
  Combobox,
  ComboboxCollection,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxGroup,
  ComboboxInput,
  ComboboxItem,
  ComboboxLabel,
  ComboboxList,
} from "@/components/ui/combobox"
import { fuzzyFilter } from "@/lib/fuzzy"
import type { TerminalPlace, TerminalPlaces } from "@/lib/terminal-places"
import { cn } from "@/lib/utils"
import type { TerminalInfo } from "@/lib/views"

/** A repository or a folder; amber when it is not a worktree Tango made for the session. The highlight of a menu item recolours an icon's lines, hence `*:`. */
export function PlaceIcon({ place }: { place: TerminalPlace }) {
  const Icon = place.repo ? GitBranchIcon : FolderIcon
  return <Icon className={cn("size-3.5 shrink-0", place.original ? "text-tg-attention-text! *:text-tg-attention-text!" : "text-muted-foreground")} aria-hidden />
}

/** The row that shows the main checkouts; a search finds them without it. */
const MORE = "main checkouts"
/** A terminal of the session, named as its tab is: "name" or "name (2)". */
interface OpenTerminal {
  terminal: string
  name: string
  count: string
  place: TerminalPlace | null
}
type Row = OpenTerminal | TerminalPlace | typeof MORE
const isTerminal = (row: Row): row is OpenTerminal => typeof row === "object" && "terminal" in row

/** The group of the open terminals, first. */
const OPEN = "Open terminals"
/** The folders' group; alone, the search field says what the list is for, so it shows no name. */
const FOLDERS = "Folders"

/** Heights in px, for a list that keeps its size while a search makes it shorter. */
const ROW = 28
const LIST_PADDING = 8

/** A press on the button at `rect`, or the focus going to it. */
function onButton(rect: DOMRect, event: Event) {
  if (event instanceof FocusEvent && event.relatedTarget instanceof Element) {
    const to = event.relatedTarget.getBoundingClientRect()
    return to.left === rect.left && to.top === rect.top
  }
  return event instanceof MouseEvent && event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom
}

/**
 * Asks where a new terminal starts, with a search field: typing finds a folder at once, Enter picks
 * the first one (the main folder before anything is typed). With `terminals`, the session's open
 * terminals come first, the last shown one at the top, and the folders without a terminal after
 * them. It is under the button that was clicked (`at`), or in the middle of the window for a
 * shortcut, with the window blurred behind it.
 */
export function TerminalMenu({
  at,
  align,
  skip,
  terminals,
  active,
  places,
  onPick,
  onShow,
  onClose,
}: {
  at: DOMRect | null
  align: "start" | "end"
  /** With one folder: picks it without asking. */
  skip: boolean
  /** The session's terminals, to go to one. Null when the menu only opens new ones (the "+"). */
  terminals: TerminalInfo[] | null
  /** The terminal the drawer shows, or showed last. */
  active: string | null
  places: TerminalPlaces
  onPick: (place: TerminalPlace) => void
  onShow: (terminal: string) => void
  onClose: () => void
}) {
  const only = skip && places.places.length < 2
  const picked = useRef(false)
  useEffect(() => {
    if (!only || picked.current) return
    picked.current = true
    onPick(places.start)
  })
  const [query, setQuery] = useState("")
  const [more, setMore] = useState(false)
  if (only) return null

  const open = openTerminals(terminals ?? [], active, places)
  const free = withoutTerminals(places, terminals ?? [])
  const searching = query.trim() !== ""
  const opened = { value: OPEN, items: open as Row[] }
  const folders = { value: FOLDERS, items: free.places as Row[] }
  const mains = { value: "Main checkouts", items: free.mains as Row[] }
  const groups = (
    searching
      ? search(open, free, query)
      : [opened, ...(more ? [folders, mains] : [{ ...folders, items: free.mains.length > 0 ? [...folders.items, MORE] : folders.items }])]
  ).filter((group) => group.items.length > 0)
  const folderRows = free.places.length + (free.mains.length === 0 ? 0 : more ? free.mains.length + 1 : 1)
  // The open terminals' name, and the folders' under them.
  const labels = open.length === 0 ? 0 : folderRows > 0 ? 2 : 1
  const rows = open.length + folderRows + labels

  return (
    <Combobox<Row>
      open
      items={groups}
      filter={null}
      // Highlights the first row on open, so Enter works at once. Combobox passes it on, but its types only allow a boolean.
      autoHighlight={"always" as unknown as boolean}
      value={null}
      inputValue={query}
      onInputValueChange={(text, { reason }) => reason === "input-change" && setQuery(text)}
      itemToStringLabel={(row) => (row === MORE ? "Main checkouts" : isTerminal(row) ? row.name + row.count : row.name)}
      onValueChange={(row) => {
        if (row === MORE) setMore(true)
        else if (row && isTerminal(row)) onShow(row.terminal)
        else if (row) onPick(row)
      }}
      onOpenChange={(open, { reason, event }) => {
        // A pick is handled above. A click on the button that opened it: the button closes it.
        if (open || reason === "item-press" || (at && onButton(at, event))) return
        onClose()
      }}
    >
      <ComboboxContent
        anchor={{ getBoundingClientRect: () => at ?? new DOMRect(window.innerWidth / 2, window.innerHeight / 2, 0, 0) }}
        align={at ? align : "center"}
        sideOffset={at ? 4 : ({ positioner }) => -positioner.height / 2}
        className="w-md min-w-0"
        backdrop={!at}
      >
        {/* It always has the focus: no ring. */}
        <ComboboxInput
          className="border-transparent! ring-0!"
          showTrigger={false}
          placeholder={open.length > 0 ? "Go to terminal or open one in…" : "Open terminal in…"}
          aria-label={open.length > 0 ? "Search terminals and folders" : "Search folders"}
        />
        <ComboboxEmpty className="absolute inset-x-0 top-11">{open.length > 0 ? "Nothing found." : "No folder found."}</ComboboxEmpty>
        <ComboboxList
          className="max-h-none"
          style={{ height: `min(${rows * ROW + LIST_PADDING}px, 26rem, calc(var(--available-height) - 3rem))` }}
        >
          {(group: (typeof groups)[number]) => (
            <ComboboxGroup key={group.value} items={group.items}>
              <ComboboxLabel className={cn(group.value === FOLDERS && open.length === 0 && "sr-only")}>
                {group.value === FOLDERS && open.length > 0 ? "New terminal" : group.value}
              </ComboboxLabel>
              <ComboboxCollection>
                {(row: Row) =>
                  row === MORE ? (
                    <ComboboxItem key={MORE} value={row} className="pr-2">
                      Main checkouts
                      <ChevronRightIcon className="ml-auto text-muted-foreground" aria-hidden />
                    </ComboboxItem>
                  ) : isTerminal(row) ? (
                    <ComboboxItem key={row.terminal} value={row} title={row.place?.path} className="pr-2">
                      {row.place ? <PlaceIcon place={row.place} /> : <SquareTerminalIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />}
                      <MiddleTruncate text={row.name} />
                      {row.count && <span className="-ml-1.5 shrink-0 whitespace-pre">{row.count}</span>}
                      {row.place?.detail && (
                        <span className={cn("ml-auto max-w-40 shrink-0 truncate pl-4 text-xs", row.place.original ? "text-tg-attention-text!" : "text-muted-foreground")}>
                          {row.place.detail}
                        </span>
                      )}
                    </ComboboxItem>
                  ) : (
                    <ComboboxItem key={row.path} value={row} title={row.path} className={cn("pr-2", row.nested && !searching && "pl-5")}>
                      <PlaceIcon place={row} />
                      <MiddleTruncate text={row.name} />
                      {row.detail && (
                        <span className={cn("ml-auto max-w-40 shrink-0 truncate pl-4 text-xs", row.original ? "text-tg-attention-text!" : "text-muted-foreground")}>
                          {row.detail}
                        </span>
                      )}
                    </ComboboxItem>
                  )
                }
              </ComboboxCollection>
            </ComboboxGroup>
          )}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  )
}

/** The terminals as their tabs name them, with the place's branch of now; the shown one first, so Enter shows it again. */
function openTerminals(terminals: TerminalInfo[], active: string | null, places: TerminalPlaces): OpenTerminal[] {
  const all = [...places.places, ...places.mains]
  const open = terminals.map((terminal, index): OpenTerminal => {
    const path = terminal.place?.path
    const place = all.find((p) => p.path === path) ?? terminal.place
    const same = terminals.slice(0, index).filter((t) => t.place?.path === path).length
    return { terminal: terminal.id, name: place?.name ?? "Terminal", count: same > 0 ? ` (${same + 1})` : "", place }
  })
  const shown = open.findIndex((row) => row.terminal === active)
  return shown > 0 ? [open[shown], ...open.slice(0, shown), ...open.slice(shown + 1)] : open
}

/** The folders that have no terminal; a repository whose folder has one is no longer indented under the folder before it. */
function withoutTerminals(places: TerminalPlaces, terminals: TerminalInfo[]) {
  const taken = new Set(terminals.flatMap((t) => t.place?.path ?? []))
  if (taken.size === 0) return places
  let parentListed = false
  const listed = places.places.flatMap((place): TerminalPlace[] => {
    if (!place.nested) parentListed = !taken.has(place.path)
    if (taken.has(place.path)) return []
    return place.nested && !parentListed ? [{ ...place, nested: false }] : [place]
  })
  return { ...places, places: listed, mains: places.mains.filter((place) => !taken.has(place.path)) }
}

/** The terminals, folders and main checkouts that match, in their groups. */
function search(open: OpenTerminal[], places: TerminalPlaces, query: string) {
  const found = fuzzyFilter([...places.places, ...places.mains], query, (place) => place.name)
  return [
    { value: OPEN, items: fuzzyFilter(open, query, (row) => row.name + row.count) as Row[] },
    { value: FOLDERS, items: found.filter((place) => places.places.includes(place)) as Row[] },
    { value: "Main checkouts", items: found.filter((place) => places.mains.includes(place)) as Row[] },
  ]
}
