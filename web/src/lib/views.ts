import type { ProjectFolder } from "@/lib/agent"

/**
 * The diff of a changed file of a repository (against its last commit), or of a file of a commit
 * or stash (against its parent).
 */
export type DiffSource = { kind: "working"; repo: string; path: string } | { kind: "commit"; hash: string; path: string }

/** What the viewer shows in the chat's place or beside it: a diff, a file or a subagent's work. */
export type Viewer =
  | { kind: "diff"; diff: DiffSource }
  | { kind: "file"; path: string }
  | { kind: "subagent"; id: string }

/** A terminal of the drawer. */
export interface TerminalInfo {
  id: string
  /** The folder its shell started in; null until it is picked. */
  cwd: string | null
  /** That folder as the session's folder list had it, for the terminal's name; null: not in the list. */
  place: ProjectFolder | null
  /** Its menu asks for the folder (the "+"); else it starts in the project's own. */
  ask: boolean
}

/** The name of a session's folder or repository. */
export function folderName(place: ProjectFolder): string {
  const path = place.nested ? place.path : place.folder
  return path.split("/").filter(Boolean).pop() || path
}

/** What a session shows besides its chat. Each session keeps its own while the window is open. */
export interface ViewState {
  /** One at a time: the next one replaces it. */
  viewer: Viewer | null
  terminals: TerminalInfo[]
  /** The terminal the drawer shows. */
  terminal: string | null
  /** The drawer is open. Closed, its shells keep running. */
  drawer: boolean
}

export const NO_VIEWS: ViewState = { viewer: null, terminals: [], terminal: null, drawer: false }

/** The same for the same thing shown: a React key. */
export function viewerKey(viewer: Viewer): string {
  if (viewer.kind === "file") return `file:${viewer.path}`
  if (viewer.kind === "subagent") return `subagent:${viewer.id}`
  const { diff } = viewer
  return diff.kind === "working" ? `diff:${diff.repo}:${diff.path}` : `diff@${diff.hash}:${diff.path}`
}

/** Adds a terminal and shows it. */
export const addTerminal = (state: ViewState, terminal: TerminalInfo): ViewState => ({
  ...state,
  terminals: [...state.terminals, terminal],
  terminal: terminal.id,
  drawer: true,
})

/** The folder picked for a terminal: a shell starts there, in place of the one it had. */
export const startTerminal = (state: ViewState, id: string, place: ProjectFolder): ViewState => ({
  ...state,
  terminal: id,
  terminals: state.terminals.map((t) => (t.id === id ? { ...t, cwd: place.path, place } : t)),
})

/** Removes a terminal (its shell ends): the next one shows, else the one before, else the drawer closes. */
export function removeTerminal(state: ViewState, id: string): ViewState {
  const index = state.terminals.findIndex((t) => t.id === id)
  if (index === -1) return state
  const terminals = state.terminals.filter((t) => t.id !== id)
  const terminal = state.terminal === id ? ((terminals[index] ?? terminals[index - 1])?.id ?? null) : state.terminal
  return { ...state, terminals, terminal, drawer: state.drawer && terminals.length > 0 }
}
