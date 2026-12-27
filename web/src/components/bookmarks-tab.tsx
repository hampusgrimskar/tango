import { BookmarkIcon } from "lucide-react"
import { useCallback, useEffect, useState } from "react"

import { BookmarksList } from "@/components/bookmarks-list"
import { PromptTab } from "@/components/prompt-tab"
import type { Bookmark, DirListing } from "@/lib/agent"
import type { TabFold } from "@/lib/fold-tabs"
import { cn } from "@/lib/utils"

/**
 * A tab on the prompt box with the number of bookmarks, in amber while the agent has added some the
 * user has not seen; it rolls up into their list, which makes them seen. Not shown without bookmarks.
 */
export function BookmarksTab({
  fold,
  bookmarks,
  listings,
  onList,
  onOpen,
  shown,
  onRemove,
  onSeen,
  reveal,
  onRevealed,
}: {
  fold: TabFold
  bookmarks: Bookmark[]
  listings: Record<string, DirListing>
  onList: (path: string) => void
  onOpen: (path: string) => void
  /** The file in the viewer, if any. */
  shown: string | null
  onRemove: (path: string) => void
  onSeen: () => void
  /** A folder to show open: it was picked in a reply or the search. */
  reveal: { path: string; n: number } | null
  onRevealed: () => void
}) {
  const [expanded, setExpanded] = useState(false)
  // Kept while the list is rolled down: the list takes it when it rolls up.
  const [folder, setFolder] = useState<{ path: string; n: number } | null>(null)
  if (reveal && reveal.n !== folder?.n) {
    setFolder(reveal)
    setExpanded(true)
  }
  useEffect(() => {
    if (reveal) onRevealed()
  }, [reveal, onRevealed])
  const unseen = bookmarks.filter((b) => b.new).length
  useEffect(() => {
    if (expanded && unseen > 0) onSeen()
  }, [expanded, unseen, onSeen])
  const change = useCallback((open: boolean) => setExpanded(open), [])
  if (bookmarks.length === 0) return null
  const label = `${bookmarks.length} bookmark${bookmarks.length === 1 ? "" : "s"}${unseen > 0 ? `, ${unseen} new` : ""}`
  return (
    <PromptTab
      fold={fold}
      keep={unseen > 0}
      expanded={expanded}
      onExpandedChange={change}
      label={label}
      summary={
        <span className={cn("flex h-[18px] items-center gap-1.5 tabular-nums", unseen > 0 && "font-medium text-tg-attention-text")}>
          <BookmarkIcon className="size-3.5 shrink-0" aria-hidden />
          {bookmarks.length}
        </span>
      }
    >
      <BookmarksList
        bookmarks={bookmarks}
        listings={listings}
        onList={onList}
        onOpen={(path) => {
          setExpanded(false)
          onOpen(path)
        }}
        shown={shown}
        onRemove={onRemove}
        reveal={folder}
      />
    </PromptTab>
  )
}
