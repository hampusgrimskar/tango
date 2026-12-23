/**
 * The files of a session's folders, for the search palette's file search (list_files in
 * agent-socket.ts). In a repository git lists them (what it ignores stays out); elsewhere the
 * folders are read, without hidden folders and node_modules, and a repository found on the way is
 * listed by git again.
 */
import { readdir } from "node:fs/promises"
import path from "node:path"

import { gitListFiles, gitRepoRoot } from "./git.js"

/** A search lists at most this many files over all its folders. */
export const MAX_LISTED_FILES = 50_000
/** Folders outside a repository are read this many levels deep. */
const MAX_DEPTH = 12
/** Never read outside a repository (a repository's own list leaves out what it ignores). */
const SKIPPED = new Set(["node_modules", ".git"])

export interface ListedFolder {
  /** Absolute. */
  root: string
  /** Relative to `root`, with "/". */
  files: string[]
  /** Folders read outside a repository, relative to `root` (also empty ones; in a repository the files say which there are). */
  dirs: string[]
}

/** The files of each folder (a folder inside another one of the list is not listed twice). */
export async function listFiles(roots: string[], max = MAX_LISTED_FILES): Promise<{ folders: ListedFolder[]; truncated: boolean }> {
  const unique = [...new Set(roots.map((r) => path.resolve(r)))]
  // A folder inside another of the list: the outer one lists it.
  const shown = unique.filter((root) => !unique.some((other) => other !== root && root.startsWith(other + path.sep)))
  let left = max
  let truncated = false
  const folders: ListedFolder[] = []
  for (const root of shown) {
    const files: string[] = []
    const dirs: string[] = []
    const add = (file: string) => {
      if (left <= 0) {
        truncated = true
        return false
      }
      files.push(file)
      left--
      return true
    }
    const inRepo = await gitRepoRoot(root)
    const listed = inRepo ? await gitListFiles(root) : null
    if (listed) {
      for (const file of listed) if (!add(file)) break
    } else {
      await walk(root, "", 0, add, dirs)
    }
    folders.push({ root, files, dirs })
    if (left <= 0) break
  }
  return { folders, truncated }
}

/** Reads `dir` (`prefix` is its path in the root) and the folders under it, noting them in `dirs`; false once `add` refused. */
async function walk(root: string, prefix: string, depth: number, add: (file: string) => boolean, dirs: string[]): Promise<boolean> {
  const dir = path.join(root, prefix)
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
  // A repository: git knows what belongs to it.
  if (prefix && entries.some((e) => e.name === ".git")) {
    const listed = await gitListFiles(dir)
    if (listed) {
      for (const file of listed) if (!add(`${prefix}/${file}`)) return false
      return true
    }
  }
  entries.sort((a, b) => a.name.localeCompare(b.name))
  for (const entry of entries) {
    const name = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) {
      if (SKIPPED.has(entry.name) || entry.name.startsWith(".") || depth >= MAX_DEPTH) continue
      if (dirs.length < MAX_LISTED_FILES) dirs.push(name)
      if (!(await walk(root, name, depth + 1, add, dirs))) return false
    } else if (entry.isFile() && entry.name !== ".DS_Store") {
      if (!add(name)) return false
    }
  }
  return true
}
