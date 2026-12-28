import { useSyncExternalStore } from "react"

import type { ConnectorInfo, Project } from "@/lib/agent"
import { NO_RULES, type AutoApproveRules } from "@/lib/auto-approve"
import { folderName } from "@/lib/utils"

/** A model with its effort; none of them: the connector's or the model's default. */
export interface ModelPick {
  connectorId: string
  model?: string
  effort?: string
}

/** A kind of work for a subsession, the same for all profiles. */
export interface Task {
  id: string
  name: string
  instructions?: string
}

/** The connectors that its projects may use, and their models. */
export interface Profile {
  id: string
  name: string
  /** One of the --tg-profile-* tokens in index.css. */
  color: string
  /** The default model: for new sessions, and for tasks without one in `tasks`. */
  standard: ModelPick
  /** By task id. A task without one uses `standard`. */
  tasks: Record<string, ModelPick>
  /** Ids of the connectors that are on. */
  connectors: string[]
}

/**
 * The profiles and what they share. The server keeps and enforces them
 * (server/src/profile-store.ts); this is its copy, with the changes made here that it has not
 * answered yet.
 */
export interface ProfileState {
  tasks: Task[]
  /** Agents are told they can start subsessions. */
  subsessions: boolean
  autoApprove: AutoApproveRules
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

const NONE: ProfileState = { tasks: [], subsessions: false, autoApprove: NO_RULES, profiles: [], projects: {} }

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
function change(message: object, next?: Partial<ProfileState>) {
  return new Promise<ProfileQuestion | null>((resolve) => {
    const request = ++requests
    // Without a connection nothing changes.
    if (!sender?.({ ...message, request })) return resolve(null)
    waiting.set(request, resolve)
    if (next) show({ ...state, ...next })
  })
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export const useProfiles = () => useSyncExternalStore(subscribe, () => state)

/** Changes what all profiles share: the permissions, and whether agents may start subsessions. */
export const changeShared = (changes: Partial<Pick<ProfileState, "autoApprove" | "subsessions">>) =>
  change({ type: "update_shared", changes }, changes)

/** The profile of the project in `root`: the chosen one, else the first; null: the chosen one is not there any more. */
export function profileOf({ profiles, projects }: ProfileState, root: string) {
  return (Object.hasOwn(projects, root) ? profiles.find((p) => p.id === projects[root]) : profiles[0]) ?? null
}

export const setProjectProfile = (root: string, id: string) =>
  change({ type: "set_project_profile", root, id }, { projects: { ...state.projects, [root]: id } })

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

export const renameProfile = (id: string, name: string) => change({ type: "update_profile", id, changes: { name } })

/** Turns connectors on or off, or changes the model for new sessions or of tasks (null: same as new sessions). `confirmed`: the server's question was answered. */
export const changeProfile = (
  id: string,
  changes: { connectors: Record<string, boolean> } | { standard: ModelPick } | { tasks: Record<string, ModelPick | null> },
  confirmed?: boolean
) => change({ type: "update_profile", id, changes, confirmed })

export const removeProfile = (id: string) => change({ type: "remove_profile", id })

/** Adds a task without a name; returns its id. */
export function addTask() {
  const id = `task-${Date.now()}`
  void change({ type: "add_task", id })
  return id
}

export const changeTask = (id: string, changes: Partial<Omit<Task, "id">>) =>
  change(
    { type: "update_task", id, changes },
    { tasks: state.tasks.map((t) => (t.id === id ? { ...t, ...changes } : t)) }
  )

export const removeTask = (id: string) => change({ type: "remove_task", id })
