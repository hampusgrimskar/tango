/**
 * A ```bookmarks block in an agent's reply: files and folders the user will want to open again
 * (the note it is told about is server/prompts/bookmarks-note.md; the chat hides the block,
 * web/src/lib/reply-blocks.ts). agent-socket.ts keeps those that exist in the project.
 */
import os from "node:os"
import path from "node:path"

/** A reply bookmarks at most this many paths. */
const MAX_PATHS = 20

/** A complete ```bookmarks block (on its own lines). */
const BLOCK = /^[ \t]*(`{3,}|~{3,})[ \t]*bookmarks[ \t]*\n([\s\S]*?)\n[ \t]*\1[ \t]*$/gm

/**
 * The paths of a reply's ```bookmarks blocks, absolute: one per line, list marks and quotes left
 * out, relative ones in `cwd`, "~" the home folder. Whether they exist is not looked at here.
 */
export function bookmarksFromReply(reply: string, cwd: string, home = os.homedir()): string[] {
  if (!reply.includes("bookmarks")) return []
  const found = new Set<string>()
  for (const [, , body] of reply.matchAll(BLOCK)) {
    for (const line of body.split("\n")) {
      let file = line
        .trim()
        .replace(/^[-*]\s+/, "")
        .replace(/^(["'`])(.*)\1$/, "$2")
        .trim()
      if (!file) continue
      if (file.startsWith("file://")) file = file.slice("file://".length)
      if (file === "~" || file.startsWith("~/")) file = path.join(home, file.slice(1))
      found.add(path.resolve(cwd, file))
      if (found.size >= MAX_PATHS) return [...found]
    }
  }
  return [...found]
}
