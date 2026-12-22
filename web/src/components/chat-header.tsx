import { ArchiveIcon, ArchiveRestoreIcon } from "lucide-react"
import { useState } from "react"

import { HeaderRow } from "@/components/title-bar"
import { Input } from "@/components/ui/input"

/** The chat's top row: the session's name (a double click renames it) and its archive button. */
export function ChatHeader({
  title,
  onRename,
  archive,
  start,
  end,
}: {
  title: string
  /** Once the session is saved. */
  onRename?: (title: string) => void
  /** Once the session is saved; `keys` is its shortcut, if any. */
  archive?: { archived: boolean; disabled: boolean; keys: string | null; onToggle: () => void }
  start: boolean
  end: boolean
}) {
  // The new name while it is being renamed.
  const [name, setName] = useState<string | null>(null)
  const save = () => {
    if (name !== null && name.trim() && name.trim() !== title) onRename?.(name.trim())
    setName(null)
  }
  const verb = archive?.archived ? "Unarchive" : "Archive"
  return (
    <HeaderRow start={start} end={end}>
      {name !== null ? (
        <Input
          autoFocus
          aria-label="Session name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          onFocus={(event) => event.currentTarget.select()}
          onBlur={save}
          onKeyDown={(event) => {
            if (event.key === "Enter") save()
            if (event.key === "Escape") setName(null)
          }}
          className="no-drag h-7 w-64 min-w-0"
        />
      ) : (
        <h1 className="flex min-w-0">
          <button
            type="button"
            title={onRename ? `${title}. Double-click to rename` : title}
            onDoubleClick={onRename && (() => setName(title))}
            // Enter and Space rename it too; a mouse click does nothing (detail counts clicks).
            onClick={(event) => {
              if (event.detail === 0 && onRename) setName(title)
            }}
            className="no-drag min-w-0 cursor-default truncate rounded px-1 font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
          >
            {title}
          </button>
        </h1>
      )}
      {archive && (
        <button
          type="button"
          aria-label={`${verb} session`}
          title={`${verb} session${archive.keys ? ` (${archive.keys})` : ""}`}
          disabled={archive.disabled}
          onClick={archive.onToggle}
          className="no-drag ml-auto flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none transition-colors hover:bg-muted/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-40"
        >
          {archive.archived ? <ArchiveRestoreIcon className="size-4" aria-hidden /> : <ArchiveIcon className="size-4" aria-hidden />}
        </button>
      )}
    </HeaderRow>
  )
}
