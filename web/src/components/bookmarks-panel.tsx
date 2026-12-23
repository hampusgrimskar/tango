import { useEffect, useState, type ReactNode } from "react"
import { ChevronRightIcon, FileIcon, FolderIcon, FolderOpenIcon, XIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import type { Bookmark, DirListing } from "@/lib/agent"
import { cn } from "@/lib/utils"

const nameOf = (path: string) => path.split("/").filter(Boolean).pop() || path
const folderOf = (path: string) => path.slice(0, path.lastIndexOf("/")) || "/"

/**
 * The side panel's Bookmarks view: the files and folders of the conversation that the agent (a
 * ```bookmarks block) or the user bookmarked. A file opens in the viewer; a folder expands into a
 * plain list of what is in it, to open files from.
 */
export function BookmarksPanel({
  bookmarks,
  listings,
  onList,
  onOpen,
  shown,
  onRemove,
  reveal,
}: {
  bookmarks: Bookmark[]
  listings: Record<string, DirListing>
  onList: (path: string) => void
  onOpen: (path: string) => void
  /** The file in the viewer, if any. */
  shown: string | null
  onRemove: (path: string) => void
  /** A folder to open (a new `n` each time): it was picked in a reply or the search. */
  reveal?: { path: string; n: number } | null
}) {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(reveal ? [reveal.path] : []))
  const [revealed, setRevealed] = useState(reveal?.n ?? 0)
  if (reveal && reveal.n !== revealed) {
    setRevealed(reveal.n)
    setExpanded((prev) => new Set([...prev, reveal.path]))
  }
  const toggle = (path: string) =>
    setExpanded((prev) => {
      const next = new Set(prev)
      if (!next.delete(path)) next.add(path)
      return next
    })
  // An open folder that is not listed yet is asked for (again after another conversation).
  useEffect(() => {
    for (const path of expanded) if (!listings[path]) onList(path)
  }, [expanded, listings, onList])

  const rows = (folder: string, depth: number): ReactNode => {
    const listing = listings[folder]
    if (!listing) return <Hint depth={depth}>Loading…</Hint>
    if (listing.error) return <Hint depth={depth} error>{listing.error}</Hint>
    if (listing.entries.length === 0) return <Hint depth={depth}>Empty folder</Hint>
    return (
      <>
        {listing.entries.map((entry) => {
          const path = `${folder === "/" ? "" : folder}/${entry.name}`
          return (
            <Row key={path} path={path} label={entry.name} dir={entry.dir} depth={depth} open={expanded.has(path)} shown={shown === path} onToggle={() => toggle(path)} onOpen={() => onOpen(path)}>
              {entry.dir && expanded.has(path) && rows(path, depth + 1)}
            </Row>
          )
        })}
        {listing.truncated && <Hint depth={depth}>Not all entries are shown.</Hint>}
      </>
    )
  }

  return (
    <section aria-label="Bookmarks" className="flex h-full w-full min-w-0 flex-col overflow-hidden">
      <header className="flex h-8 shrink-0 items-center gap-2 border-b pr-1 pl-3">
        <span className="min-w-0 flex-1 truncate font-medium">Bookmarks</span>
      </header>
      <ul aria-label="Bookmarked files and folders" className="min-h-0 flex-1 overflow-y-auto py-1 text-sm">
        {bookmarks.map((bookmark) => (
          <Row
            key={bookmark.path}
            path={bookmark.path}
            label={nameOf(bookmark.path)}
            detail={folderOf(bookmark.path)}
            dir={bookmark.dir}
            depth={0}
            open={expanded.has(bookmark.path)}
            shown={shown === bookmark.path}
            onToggle={() => toggle(bookmark.path)}
            onOpen={() => onOpen(bookmark.path)}
            onRemove={() => onRemove(bookmark.path)}
          >
            {bookmark.dir && expanded.has(bookmark.path) && rows(bookmark.path, 1)}
          </Row>
        ))}
      </ul>
    </section>
  )
}

/** A file or folder; a folder's open list follows as `children`. */
function Row({
  path,
  label,
  detail,
  dir,
  depth,
  open,
  shown,
  onToggle,
  onOpen,
  onRemove,
  children,
}: {
  path: string
  label: string
  /** Beside the name, muted: the folder of a bookmark. */
  detail?: string
  dir: boolean
  depth: number
  open: boolean
  shown: boolean
  onToggle: () => void
  onOpen: () => void
  /** A bookmark itself (not what is in a bookmarked folder): it can be removed. */
  onRemove?: () => void
  children?: ReactNode
}) {
  const Icon = dir ? (open ? FolderOpenIcon : FolderIcon) : FileIcon
  return (
    <li>
      <div className={cn("group/row flex h-8 min-w-0 items-center pr-1 hover:bg-tg-side-hover", shown && "bg-tg-side-selected")}>
        <button
          type="button"
          aria-expanded={dir ? open : undefined}
          aria-current={shown ? "true" : undefined}
          title={path}
          onClick={dir ? onToggle : onOpen}
          className="flex h-full min-w-0 flex-1 items-center gap-1 pr-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset"
          style={{ paddingLeft: 8 + depth * 14 }}
        >
          {dir ? (
            <ChevronRightIcon
              aria-hidden
              className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none", open && "rotate-90")}
            />
          ) : (
            <span aria-hidden className="w-3.5 shrink-0" />
          )}
          <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-12 shrink truncate">{label}</span>
          {detail && <span className="min-w-0 shrink-[9999] truncate pl-1 text-xs text-muted-foreground">{detail}</span>}
        </button>
        {onRemove && (
          <Tooltip disableHoverablePopup>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={`Remove the bookmark of ${label}`}
                  className="shrink-0 text-muted-foreground opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100"
                  onClick={onRemove}
                />
              }
            >
              <XIcon />
            </TooltipTrigger>
            <TooltipContent side="bottom">Remove bookmark</TooltipContent>
          </Tooltip>
        )}
      </div>
      {children && <ul>{children}</ul>}
    </li>
  )
}

function Hint({ depth, error, children }: { depth: number; error?: boolean; children: ReactNode }) {
  return (
    <li className={cn("py-0.5 pr-2 text-xs", error ? "text-destructive" : "text-muted-foreground")} style={{ paddingLeft: 8 + depth * 14 + 18 }}>
      {children}
    </li>
  )
}
