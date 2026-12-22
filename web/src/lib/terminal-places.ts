import type { ProjectFolder } from "@/lib/agent"

/** A folder a terminal can start in, as its tab and the menu of the "+" show it. */
export interface TerminalPlace {
  path: string
  name: string
  repo: boolean
  /** A repository under the folder before it. */
  nested: boolean
  /** After the name in the tab: the worktree's branch, or, in a session with worktrees, that it is not one. */
  note: string | null
  /** The same in the menu, which also has the branch of the other repositories. */
  detail: string | null
  /** Not a worktree Tango made for the session (ownWorktrees): other sessions may work in it. Amber. */
  original: boolean
}

export interface TerminalPlaces {
  /** The project's folders and repositories, `start` first. */
  places: TerminalPlace[]
  /** The repositories the session has worktrees of, where the user has them. */
  mains: TerminalPlace[]
  /** The project's main one. */
  start: TerminalPlace
}

/** The user's home folder: for a project without any folder of the user's own. */
const HOME: TerminalPlace = { path: "~", name: "Home", repo: false, nested: false, note: null, detail: null, original: true }

const nameOf = (path: string) => path.split("/").filter(Boolean).pop() || path

/**
 * The project's folders (`ProjectFolder.folder`) that the session works on in a worktree Tango made
 * for it. Everything else is shown in amber: other sessions may work in the same files.
 */
export const ownWorktrees = (entries: ProjectFolder[]) => new Set(entries.filter((e) => e.main).map((e) => e.folder))

/**
 * Where the terminals of a session can start, from the folders of its project. `hidden`: the folder
 * Tango made for the project, which holds Tango's own files and is left out.
 */
export function terminalPlaces(entries: ProjectFolder[], hidden: string | null): TerminalPlaces {
  const listed = entries.filter((e) => e.folder !== hidden)
  const separate = ownWorktrees(listed)
  const places = listed.map((e): TerminalPlace => {
    const original = !separate.has(e.folder)
    const shared = original && separate.size > 0
    const branch = e.repo ? (e.branch ?? "No commit") : null
    const note = shared ? (e.repo ? "shared" : "shared folder") : e.worktree ? branch : null
    return { path: e.path, name: nameOf(e.nested ? e.path : e.folder), repo: e.repo, nested: e.nested, note, detail: note ?? branch, original }
  })
  // The repositories the session has worktrees of, where the user has them.
  const mains = listed.flatMap((e): TerminalPlace[] =>
    e.main
      ? [{ path: e.folder, name: nameOf(e.folder), repo: true, nested: false, note: "main checkout", detail: e.main.branch ?? "No commit", original: true }]
      : []
  )
  // The project's root; without it the first repository linked to the project, else the first folder.
  const start = (hidden === null ? places[0] : (places.find((p) => p.repo) ?? places[0])) ?? HOME
  // It comes first in the menu, with the repositories under it.
  const at = places.indexOf(start)
  let end = at + 1
  while (places[end]?.nested) end++
  return { places: at > 0 ? [...places.slice(at, end), ...places.slice(0, at), ...places.slice(end)] : places, mains, start }
}
