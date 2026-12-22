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

/** A repository or a folder; amber when it is not a worktree Tango made for the session. The highlight of a menu item recolours an icon's lines, hence `*:`. */
export function PlaceIcon({ place }: { place: TerminalPlace }) {
  const Icon = place.repo ? GitBranchIcon : FolderIcon
  return <Icon className={cn("size-3.5 shrink-0", place.original ? "text-tg-attention-text! *:text-tg-attention-text!" : "text-muted-foreground")} aria-hidden />
}

/** The row that shows the main checkouts; a search finds them without it. */
const MORE = "main checkouts"
type Row = TerminalPlace | typeof MORE

/** The first group; the search field says what the list is for, so it shows no name. */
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
 * the first one (the main folder before anything is typed). It is under the button that was clicked
 * (`at`), or in the middle of the window for a shortcut, with the window blurred behind it.
 */
export function TerminalMenu({
  at,
  align,
  skip,
  running,
  places,
  onPick,
  onClose,
}: {
  at: DOMRect | null
  align: "start" | "end"
  /** With one folder: picks it without asking. */
  skip: boolean
  /** To go to a terminal: the folders that have one, marked in the list. Null when a pick always opens a new one. */
  running: Set<string> | null
  places: TerminalPlaces
  onPick: (place: TerminalPlace) => void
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

  const searching = query.trim() !== ""
  const showMains = more || searching
  const folders = { value: FOLDERS, items: places.places as Row[] }
  const mains = { value: "Main checkouts", items: places.mains as Row[] }
  const groups = !showMains
    ? [{ ...folders, items: places.mains.length > 0 ? [...folders.items, MORE] : folders.items }]
    : (searching ? search(places, query) : [folders, mains]).filter((group) => group.items.length > 0)
  const rows = places.places.length + (places.mains.length === 0 ? 0 : more ? places.mains.length + 1 : 1)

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
      itemToStringLabel={(row) => (row === MORE ? "Main checkouts" : row.name)}
      onValueChange={(row) => {
        if (row === MORE) setMore(true)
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
        <ComboboxInput className="border-transparent! ring-0!" showTrigger={false} placeholder={running?.size ? "Go to terminal in…" : "Open terminal in…"} aria-label="Search folders" />
        <ComboboxEmpty className="absolute inset-x-0 top-11">No folder found.</ComboboxEmpty>
        <ComboboxList
          className="max-h-none"
          style={{ height: `min(${rows * ROW + LIST_PADDING}px, 26rem, calc(var(--available-height) - 3rem))` }}
        >
          {(group: (typeof groups)[number]) => (
            <ComboboxGroup key={group.value} items={group.items}>
              <ComboboxLabel className={cn(group.value === FOLDERS && "sr-only")}>{group.value}</ComboboxLabel>
              <ComboboxCollection>
                {(row: Row) =>
                  row === MORE ? (
                    <ComboboxItem key={MORE} value={row} className="pr-2">
                      Main checkouts
                      <ChevronRightIcon className="ml-auto text-muted-foreground" aria-hidden />
                    </ComboboxItem>
                  ) : (
                    <ComboboxItem key={row.path} value={row} title={row.path} className={cn("pr-2", row.nested && !searching && "pl-5")}>
                      <PlaceIcon place={row} />
                      <MiddleTruncate text={row.name} />
                      {running?.has(row.path) && (
                        <span title="Has a terminal" className="flex shrink-0">
                          <SquareTerminalIcon className="size-3.5 text-muted-foreground" aria-hidden />
                          <span className="sr-only">, has a terminal</span>
                        </span>
                      )}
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

/** The folders and main checkouts that match, in their groups. */
function search(places: TerminalPlaces, query: string) {
  const found = fuzzyFilter([...places.places, ...places.mains], query, (place) => place.name)
  return [
    { value: FOLDERS, items: found.filter((place) => places.places.includes(place)) as Row[] },
    { value: "Main checkouts", items: found.filter((place) => places.mains.includes(place)) as Row[] },
  ]
}
