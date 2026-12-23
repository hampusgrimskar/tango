// Files and folders by name for the search palette (components/search-palette.tsx), from the
// server's list of the session's files ("file_list", lib/agent.ts). The folders are those in the
// project's folders (not those folders themselves): the ones the server read, and those holding a file.
import type { ProjectFileList } from "@/lib/agent"

export interface FileHit {
  /** Absolute. */
  path: string
  /** The file's or folder's name. */
  name: string
  /** The folder it is in as shown, from the project folder's name. */
  folder: string
  dir: boolean
}

interface Entry {
  /** Absolute. */
  path: string
  /** As shown: the project folder's name, then the path in it ("tango/web/src/App.tsx"). */
  shown: string
  /** As matched: the path in the project folder (typing the project folder's name does not list all it holds). */
  matched: string
  dir: boolean
}

/** Each list's entries, made once per list. */
const entriesOf = new WeakMap<ProjectFileList, Entry[]>()

function entries(list: ProjectFileList) {
  let found = entriesOf.get(list)
  if (found) return found
  found = []
  for (const { root, files, dirs } of list.folders) {
    const base = root.replace(/\/+$/, "")
    const rootName = base.split("/").pop() || base
    // Not the project's folders themselves: what is in them is what is searched for.
    const folders = new Set<string>(dirs ?? [])
    for (const file of files) {
      found.push({ path: `${base}/${file}`, shown: `${rootName}/${file}`, matched: file, dir: false })
      for (let slash = file.lastIndexOf("/"); slash > 0; slash = file.lastIndexOf("/", slash - 1)) {
        const folder = file.slice(0, slash)
        if (folders.has(folder)) break
        folders.add(folder)
      }
    }
    for (const folder of folders) found.push({ path: `${base}/${folder}`, shown: `${rootName}/${folder}`, matched: folder, dir: true })
  }
  entriesOf.set(list, found)
  return found
}

/**
 * The files or folders (`kind`) whose name or path matches what was typed, best first: the name
 * starts with the text, the name has every word, the path has every word, the name has the letters
 * in order ("flsr" finds "file-search.ts"). Shorter paths first within each.
 */
export function searchFiles(list: ProjectFileList, query: string, limit: number, kind: "files" | "folders" | "both" = "both"): FileHit[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return []
  const letters = words.join("")
  const ranked: Array<{ rank: number; entry: Entry }> = []
  for (const entry of entries(list)) {
    if ((kind === "files" && entry.dir) || (kind === "folders" && !entry.dir)) continue
    // A folder's path ends with "/": "plans/" finds plans itself and the files in it.
    const lower = entry.matched.toLowerCase() + (entry.dir ? "/" : "")
    const name = entry.matched.slice(entry.matched.lastIndexOf("/") + 1).toLowerCase()
    let rank: number
    if (name.startsWith(words[0]) && words.every((w) => name.includes(w))) rank = 0
    else if (words.every((w) => name.includes(w))) rank = 1
    else if (words.every((w) => lower.includes(w))) rank = 2
    else {
      // Letters in order: only for three or more, else nearly every name has them.
      const span = letters.length >= 3 ? spanOf(name, letters) : null
      if (span === null) continue
      rank = 3 + span / 1000
    }
    ranked.push({ rank, entry })
  }
  ranked.sort((a, b) => a.rank - b.rank || a.entry.shown.length - b.entry.shown.length)
  return ranked.slice(0, limit).map(({ entry }) => {
    const slash = entry.shown.lastIndexOf("/")
    return {
      path: entry.path,
      name: entry.shown.slice(slash + 1),
      folder: slash === -1 ? "" : entry.shown.slice(0, slash),
      dir: entry.dir,
    }
  })
}

/** The length of the shortest part of `name` that has `letters` in order; null without one. */
function spanOf(name: string, letters: string): number | null {
  let best: number | null = null
  for (let start = name.indexOf(letters[0]); start !== -1; start = name.indexOf(letters[0], start + 1)) {
    let at = start
    for (let i = 1; i < letters.length && at !== -1; i++) at = name.indexOf(letters[i], at + 1)
    if (at === -1) break
    if (best === null || at - start < best) best = at - start
  }
  return best
}
