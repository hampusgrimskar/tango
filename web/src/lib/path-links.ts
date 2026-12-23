// Links to files and folders in agent replies ([spec.md](/abs/docs/spec.md), components/markdown.tsx):
// a click opens the file or folder and bookmarks it (openPath in lib/agent.ts). Paths in inline
// code stay code: the agent decides what is a link (server/prompts/behaviour.md).
import { createContext } from "react"

import type { Bookmark } from "@/lib/agent"

/** What a click on a link to a path does; null where such links stay plain links (no conversation). */
export const PathLinkContext = createContext<((path: string) => void) | null>(null)

/** The conversation's bookmarks, for the line under a reply that bookmarked some (components/chat-entry.tsx). */
export const BookmarksContext = createContext<Bookmark[]>([])

/**
 * The bookmark a path of a ```bookmarks block became, if it is one now: the same absolute path, or
 * one that ends with the relative path ("docs/spec.md", "~/notes/a.md"). The server resolved it in
 * the agent's folder, which the UI does not know.
 */
export function bookmarkFor(written: string, bookmarks: Bookmark[]): Bookmark | undefined {
  const path = written.replace(/^file:\/\//, "").replace(/^\.\//, "").replace(/\/+$/, "")
  if (!path) return undefined
  if (path.startsWith("/")) return bookmarks.find((b) => b.path === path)
  const tail = "/" + path.replace(/^~\//, "")
  return bookmarks.find((b) => b.path.endsWith(tail))
}
