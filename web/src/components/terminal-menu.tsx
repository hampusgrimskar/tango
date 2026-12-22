import { FolderIcon, GitBranchIcon } from "lucide-react"
import { useEffect, useRef } from "react"

import { MiddleTruncate } from "@/components/middle-truncate"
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
} from "@/components/ui/dropdown-menu"
import type { TerminalPlace, TerminalPlaces } from "@/lib/terminal-places"
import { cn } from "@/lib/utils"

/** A repository or a folder; amber when it is not a worktree Tango made for the session. The highlight of a menu item recolours an icon's lines, hence `*:`. */
export function PlaceIcon({ place }: { place: TerminalPlace }) {
  const Icon = place.repo ? GitBranchIcon : FolderIcon
  return <Icon className={cn("size-3.5 shrink-0", place.original ? "text-tg-attention-text! *:text-tg-attention-text!" : "text-muted-foreground")} aria-hidden />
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

/** The folders a new terminal can start in, as the content of a menu. */
export function PlaceItems({ places, onPick }: { places: TerminalPlaces; onPick: (place: TerminalPlace) => void }) {
  return (
    <>
      <DropdownMenuGroup>
        <DropdownMenuLabel>Open terminal in</DropdownMenuLabel>
        {places.places.map((place) => (
          <PlaceItem key={place.path} place={place} onOpen={onPick} />
        ))}
      </DropdownMenuGroup>
      {places.mains.length > 0 && (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>Main checkouts</DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="max-w-md min-w-56">
              {places.mains.map((place) => (
                <PlaceItem key={place.path} place={place} onOpen={onPick} />
              ))}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        </>
      )}
    </>
  )
}

/**
 * Asks where the first terminal of a session starts: under the button that was clicked (`at`), or
 * in the middle of the window for the shortcut. The main folder has the focus, so Enter picks it.
 * With one folder it is picked without asking.
 */
export function FirstTerminalMenu({
  at,
  places,
  onPick,
  onClose,
}: {
  at: DOMRect | null
  places: TerminalPlaces
  onPick: (place: TerminalPlace) => void
  onClose: () => void
}) {
  const only = places.places.length < 2
  const pickMain = useRef(() => onPick(places.start))
  useEffect(() => {
    if (only) pickMain.current()
  }, [only])
  // The menu focuses itself when it opens, and again when the mouse leaves an item.
  const focused = useRef(false)
  if (only) return null
  const anchor = { getBoundingClientRect: () => at ?? new DOMRect(window.innerWidth / 2, window.innerHeight / 2, 0, 0) }
  return (
    <DropdownMenu
      open
      onOpenChange={(open, { event }) => {
        // A click on the button that opened it: the button closes it.
        const onButton = at && event instanceof MouseEvent && event.clientX >= at.left && event.clientX <= at.right && event.clientY >= at.top && event.clientY <= at.bottom
        if (!open && !onButton) onClose()
      }}
    >
      <DropdownMenuContent
        onFocus={(event) => {
          if (focused.current || event.target !== event.currentTarget) return
          focused.current = true
          event.currentTarget.querySelector<HTMLElement>("[role=menuitem]")?.focus()
        }}
        anchor={anchor}
        align={at ? "end" : "center"}
        sideOffset={at ? 4 : ({ positioner }) => -positioner.height / 2}
        className="w-auto max-w-md min-w-64"
      >
        <PlaceItems places={places} onPick={onPick} />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
