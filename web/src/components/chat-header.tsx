import { ChevronRightIcon } from "lucide-react"
import { useState, type ReactNode } from "react"

import { HeaderRow } from "@/components/title-bar"
import { Input } from "@/components/ui/input"

/** The chat's top row: the project, a subsession's parent, and the session's name (a double click renames it). */
export function ChatHeader({
  project,
  badge,
  onShowProject,
  parent,
  title,
  onRename,
  start,
  end,
}: {
  /** The name of the session's project; null on a new session, whose screen has the picker. */
  project: string | null
  /** The project's profile badge with its menu; none with one profile. */
  badge?: ReactNode
  /** Opens the project in the sessions list. */
  onShowProject: () => void
  /** In a subsession: the session whose agent started it. */
  parent: { title: string; onOpen: () => void } | null
  title: string
  /** Once the session is saved. */
  onRename?: (title: string) => void
  start: boolean
  end: boolean
}) {
  // The new name while it is being renamed.
  const [name, setName] = useState<string | null>(null)
  const save = () => {
    if (name !== null && name.trim() && name.trim() !== title) onRename?.(name.trim())
    setName(null)
  }
  return (
    <HeaderRow start={start} end={end} className="gap-1">
      {project !== null && (
        <span className="flex max-w-2/5 shrink-0 items-center gap-1 text-muted-foreground">
          {badge}
          <button
            type="button"
            title={`Show ${project} in the sessions`}
            onClick={onShowProject}
            className="no-drag min-w-0 truncate rounded px-1 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
          >
            {project}
          </button>
          <ChevronRightIcon className="size-3.5 shrink-0 text-tg-text-faint" aria-hidden />
        </span>
      )}
      {parent !== null && (
        // Gives way before the subsession's own name does.
        <span className="flex max-w-56 min-w-0 shrink-[4] items-center gap-1 text-muted-foreground">
          <button
            type="button"
            title={`Open ${parent.title}`}
            onClick={parent.onOpen}
            className="no-drag min-w-0 truncate rounded px-1 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
          >
            {parent.title}
          </button>
          <ChevronRightIcon className="size-3.5 shrink-0 text-tg-text-faint" aria-hidden />
        </span>
      )}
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
    </HeaderRow>
  )
}
