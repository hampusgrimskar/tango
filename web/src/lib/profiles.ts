import { useSyncExternalStore } from "react"

import type { ConnectorInfo, Project } from "@/lib/agent"
import type { AutoApproveRules } from "@/lib/auto-approve"
import { folderName } from "@/lib/utils"

/** A model with its effort; none of them: the connector's or the model's default. */
export interface ModelPick {
  connectorId: string
  model?: string
  effort?: string
}

/** A kind of work for a subsession; each profile has its own. */
export interface Task {
  id: string
  name: string
  instructions?: string
  /** Its model in the profile; without one the profile's `standard`. */
  pick?: ModelPick
}

/** The starred models or agent configs by connector id. */
export type Favourites = Record<string, string[]>

/** Which list of stars. */
export type FavouriteKind = "favouriteModels" | "favouriteAgents"

/** The connectors that its projects may use, and their models. */
export interface Profile {
  id: string
  name: string
  /** One of the --tg-profile-* tokens in index.css. */
  color: string
  /** The default model: for new sessions, and for tasks without a `pick`. */
  standard: ModelPick
  /** Agents are told they can start subsessions. */
  subsessions: boolean
  tasks: Task[]
  /** The permission requests Tango answers itself. */
  autoApprove: AutoApproveRules
  favouriteModels: Favourites
  favouriteAgents: Favourites
  /** Ids of the connectors that are on. */
  connectors: string[]
}

/**
 * The profiles. The server keeps and enforces them (server/src/profile-store.ts); this is its
 * copy, with the changes made here that it has not answered yet.
 */
export interface ProfileState {
  /** The first one is that of every project without a chosen one. */
  profiles: Profile[]
  /** The id of the profile chosen for each project, by the project's root folder. */
  projects: Record<string, string>
  /** Why the server could not read them: then there is nothing to show or change. */
  error?: string
}

/** What the user has to confirm before the server makes a change (server/src/profile-store.ts). */
export interface ProfileQuestion {
  /** How many sessions it blocks, and the ids of their connectors. */
  sessions: number
  connectors: string[]
}

const NONE: ProfileState = { profiles: [], projects: {} }

let state = NONE
/** The server's latest, shown once it has answered every change made here. */
let server = state
/** What to do with the answers that are still to come, by the id of their request. */
const waiting = new Map<number, (question: ProfileQuestion | null) => void>()
let requests = 0
let sender: ((message: object) => boolean) | null = null
const listeners = new Set<() => void>()

function show(next: ProfileState) {
  state = next
  for (const listener of listeners) listener()
}

/** Where changes go (useAgent's connection); null to stop. */
export function setProfilesSender(send: ((message: object) => boolean) | null) {
  sender = send
}

/** Takes the server's profiles; `hello`: with "hello" of a new connection, which answers nothing sent before. */
export function applyServerProfiles(next: ProfileState | null, hello = false, error?: string) {
  server = next ?? { ...NONE, error }
  if (hello) {
    for (const answer of waiting.values()) answer(null)
    waiting.clear()
  }
  if (waiting.size === 0) show(server)
}

/** The server answered a change: made or refused, or not made yet because of a question. */
export function profileChangeAnswered(request: number, question: ProfileQuestion | null) {
  waiting.get(request)?.(question)
  waiting.delete(request)
  if (waiting.size === 0) show(server)
}

/**
 * Sends a change, and shows `next` until the server answers (what is typed or switched does not
 * wait). Resolves with the question the server asks instead of making it, else null.
 */
function change(message: object, next?: ProfileState) {
  return new Promise<ProfileQuestion | null>((resolve) => {
    const request = ++requests
    // Without a connection nothing changes.
    if (!sender?.({ ...message, request })) return resolve(null)
    waiting.set(request, resolve)
    if (next) show(next)
  })
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export const useProfiles = () => useSyncExternalStore(subscribe, () => state)

/** The state with `edit` made to the profile; the same state when there is no such profile. */
const editing = (profileId: string, edit: (profile: Profile) => Profile): ProfileState => ({
  ...state,
  profiles: state.profiles.map((p) => (p.id === profileId ? edit(p) : p)),
})

/** The profile with this id. */
export const profileById = ({ profiles }: ProfileState, id: string) => profiles.find((p) => p.id === id) ?? null

/** The model of a task in a profile. */
export const modelOf = (profile: Profile, task: Task): ModelPick => task.pick ?? profile.standard

/** The profile of the project in `root`: the chosen one, else the first; null: the chosen one is not there any more. */
export function profileOf({ profiles, projects }: ProfileState, root: string) {
  return (Object.hasOwn(projects, root) ? profiles.find((p) => p.id === projects[root]) : profiles[0]) ?? null
}

export const setProjectProfile = (root: string, id: string) =>
  change({ type: "set_project_profile", root, id }, { ...state, projects: { ...state.projects, [root]: id } })

/** "Used by a, b and 2 more"; null when no project has the profile. */
export function usedBy(state: ProfileState, projects: Project[], profileId: string) {
  const roots = new Set([...projects.map((p) => p.root), ...Object.keys(state.projects)])
  const names = [...roots]
    .filter((root) => profileOf(state, root)?.id === profileId)
    .map((root) => projects.find((p) => p.root === root)?.name ?? folderName(root))
  if (names.length === 0) return null
  let shown = names.length
  while (shown > 1 && names.slice(0, shown).join(", ").length > 40) shown--
  const rest = names.length - shown
  const parts = rest > 0 ? [...names.slice(0, shown), `${rest} more`] : names
  return `Used by ${parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts[0]}`
}

/** "Blocks 2 sessions using OpenCode" (`ids`: the connectors' ids); null when there are no such sessions. */
export function blocksText(sessions: number, ids: string[], connectors: ConnectorInfo[]) {
  if (sessions === 0) return null
  const names = connectors.filter((c) => ids.includes(c.id)).map((c) => c.name)
  return `Blocks ${sessions} ${sessions === 1 ? "session" : "sessions"} using ${names.join(", ")}`
}

/** Adds a profile with the model for new sessions of the first one; returns its id. */
export function addProfile() {
  const id = `profile-${Date.now()}`
  void change({ type: "add_profile", id, name: "New profile" })
  return id
}

export const renameProfile = (id: string, name: string) =>
  change({ type: "update_profile", id, changes: { name } }, editing(id, (p) => ({ ...p, name })))

/** Whether agents in the projects of the profile are told they can start subsessions. */
export const setSubsessions = (profileId: string, subsessions: boolean) =>
  change({ type: "update_profile", id: profileId, changes: { subsessions } }, editing(profileId, (p) => ({ ...p, subsessions })))

/** The permission requests that Tango answers itself in the projects of the profile. */
export const setAutoApprove = (profileId: string, autoApprove: AutoApproveRules) =>
  change({ type: "update_profile", id: profileId, changes: { autoApprove } }, editing(profileId, (p) => ({ ...p, autoApprove })))

/** Stars or unstars a model or agent config of a connector in the profile. */
export function toggleFavourite(profileId: string, kind: FavouriteKind, connectorId: string, id: string) {
  const profile = profileById(state, profileId)
  if (!profile) return Promise.resolve(null)
  const all = profile[kind]
  const ids = all[connectorId] ?? []
  const nextIds = ids.includes(id) ? ids.filter((i) => i !== id) : [...ids, id]
  const others = Object.fromEntries(Object.entries(all).filter(([c]) => c !== connectorId))
  const next = nextIds.length > 0 ? { ...others, [connectorId]: nextIds } : others
  return change({ type: "update_profile", id: profileId, changes: { [kind]: next } }, editing(profileId, (p) => ({ ...p, [kind]: next })))
}

/** Turns connectors on or off, or changes the model for new sessions. `confirmed`: the server's question was answered. */
export function changeProfile(id: string, changes: { connectors: Record<string, boolean> } | { standard: ModelPick }, confirmed?: boolean) {
  return change({ type: "update_profile", id, changes, confirmed })
}

export const removeProfile = (id: string) => change({ type: "remove_profile", id })

/** Adds a task without a name to the profile; returns its id. */
export function addProfileTask(profileId: string) {
  const id = `task-${Date.now()}`
  void change({ type: "add_task", profileId, id })
  return id
}

/** Changes a task of the profile: its name, instructions or model (`pick`; null: same as new sessions). */
export const changeProfileTask = (profileId: string, id: string, changes: Partial<Omit<Task, "id" | "pick">> & { pick?: ModelPick | null }) =>
  change(
    { type: "update_task", profileId, id, changes },
    editing(profileId, (p) => ({
      ...p,
      tasks: p.tasks.map((t) => {
        if (t.id !== id) return t
        const { pick, ...rest } = changes
        const next: Task = { ...t, ...rest }
        if (pick === null) delete next.pick
        else if (pick) next.pick = pick
        return next
      }),
    }))
  )

export const removeProfileTask = (profileId: string, id: string) =>
  change({ type: "remove_task", profileId, id }, editing(profileId, (p) => ({ ...p, tasks: p.tasks.filter((t) => t.id !== id) })))

/**
 * Copies tasks of other profiles into the profile as new tasks. A model that is off or not offered there becomes
 * its model for new sessions, and a name it has gets " (2)", or the next free number (the server does it).
 */
export const importTasks = (profileId: string, from: Array<{ profileId: string; taskId: string }>) =>
  change({ type: "import_tasks", profileId, from })
