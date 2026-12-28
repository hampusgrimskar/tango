import { randomUUID } from "node:crypto"
import { link, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises"
import path from "node:path"
import { isDeepStrictEqual } from "node:util"

import { NO_AUTO_APPROVE, parseAutoApprove, type AutoApprove } from "./auto-approve.js"
import { DATA_DIR } from "./data-dir.js"
import type { AppSettings, SettingsStore } from "./settings-store.js"
import type { StoredSession } from "./session-store.js"
import type { SubsessionRule } from "./subsessions.js"

/** Where the profiles are kept. */
export const DEFAULT_PROFILES_FILE = path.join(DATA_DIR, "profiles.json")

/** The --tg-profile-* tokens of web/src/index.css; a new profile gets one that is free. */
const COLORS = ["blue", "green", "amber", "violet", "teal", "pink"]

/** A model with its effort; without a model: the connector's default. */
export interface ModelPick {
  connectorId: string
  model?: string
  effort?: string
}

/** A kind of work that agents give to a subsession. */
export interface Task {
  id: string
  name: string
  instructions?: string
}

/** The models and connectors of the projects that have it. */
interface StoredProfile {
  id: string
  name: string
  color: string
  /** Which connectors are on, by id. Every change stores them all; see `isOn` for one that is not in it. */
  connectors: Record<string, boolean>
  /** For new sessions. */
  standard: ModelPick
  /** By task id. A task without one uses `standard`. */
  tasks: Record<string, ModelPick>
}

export interface Profile extends Omit<StoredProfile, "connectors"> {
  /** Ids of the connectors that are on: only these may be used in its projects. */
  connectors: string[]
}

/** What profiles.json has. */
interface Stored<P = StoredProfile> {
  /** Shared by all profiles, like everything but `profiles` and `projects`. */
  tasks: Task[]
  /** Agents are told they can start subsessions. */
  subsessions: boolean
  /** Permission requests Tango answers itself (auto-approve.ts). */
  autoApprove: AutoApprove
  /** The first one is that of every project without a chosen one; it is never deleted. */
  profiles: P[]
  /** The id of the profile chosen for each project, by the project's root folder. */
  projects: Record<string, string>
}
export type ProfileState = Stored<Profile>

/** What the user has to confirm before a change is made. */
export interface ProfileQuestion {
  /** How many sessions it blocks, and their connectors. */
  sessions: number
  connectors: string[]
}

/** A change that is refused; the message is for the user. */
export class ProfileError extends Error {}

const exists = (file: string) =>
  stat(file).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return false
      throw error
    }
  )

/** A connector that a later Tango added is off where the user turned one off, else on. */
const isOn = ({ connectors }: StoredProfile, id: string) =>
  Object.hasOwn(connectors, id) ? connectors[id] : Object.values(connectors).every((on) => on)

/** The profile of the project in `root`: the chosen one, else the first; null: the chosen one is not there any more. */
export function profileFor({ profiles, projects }: ProfileState, root: string): Profile | null {
  return Object.hasOwn(projects, root) ? (profiles.find((p) => p.id === projects[root]) ?? null) : profiles[0]
}

export const PROFILE_GONE = "The profile of this project no longer exists, so choose another one"

/** Why the project in `root` may not use the connector; null when it may. */
export function refusalOf(state: ProfileState, root: string, connector: { id: string; name: string }): string | null {
  const profile = profileFor(state, root)
  if (!profile) return PROFILE_GONE
  return profile.connectors.includes(connector.id) ? null : `The profile ${profile.name} does not allow ${connector.name}`
}

/** Whether a profile allows the connector: for what belongs to no project (its lists, the start ahead). */
export const allowedSomewhere = ({ profiles }: ProfileState, connectorId: string) =>
  profiles.some((p) => p.connectors.includes(connectorId))

/**
 * The tasks with the model that the profile has for each, else its model for new sessions. A model
 * that its connector does not offer any more (`offered`: the lists as last reported) gives the
 * default one of the same connector.
 */
export function rulesOf(state: ProfileState, profile: Profile, offered: ModelLists): SubsessionRule[] {
  return state.tasks.map(({ id, name, instructions }) => ({
    task: name,
    ...known(Object.hasOwn(profile.tasks, id) ? profile.tasks[id] : profile.standard, offered),
    ...(instructions ? { instructions } : {}),
  }))
}

type ModelLists = Record<string, { choices: Array<{ id: string }> } | undefined>
function known(pick: ModelPick, offered: ModelLists): ModelPick {
  const list = offered[pick.connectorId]?.choices
  return !pick.model || !list?.length || list.some((c) => c.id === pick.model) ? pick : { connectorId: pick.connectorId }
}

const MAX_TASKS = 50

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value)
const text = (value: unknown, max: number) => (typeof value === "string" ? value.slice(0, max) : "")
const readName = (value: unknown) => text(value, 1000).trim().slice(0, 40)
const isId = (value: unknown): value is string => typeof value === "string" && /^[\w-]{1,64}$/.test(value)

/** A model as the UI or the file gives it; null: not one. */
function readPick(value: unknown): ModelPick | null {
  if (!isRecord(value) || !text(value.connectorId, 100)) return null
  const pick: ModelPick = { connectorId: text(value.connectorId, 100) }
  for (const key of ["model", "effort"] as const) if (text(value[key], 200)) pick[key] = text(value[key], 200)
  return pick
}

function readTask(value: unknown): Task | null {
  if (!isRecord(value) || !isId(value.id)) return null
  const instructions = text(value.instructions, 4000)
  return { id: value.id, name: text(value.name, 200), ...(instructions ? { instructions } : {}) }
}

function readProfile(value: unknown): StoredProfile | null {
  if (!isRecord(value) || !isRecord(value.tasks) || !isRecord(value.connectors)) return null
  const { id, name, color, connectors } = value
  const standard = readPick(value.standard)
  if (!standard || !Object.values(connectors).every((on) => typeof on === "boolean")) return null
  if (typeof id !== "string" || !id || !readName(name) || !COLORS.some((c) => c === color)) return null
  const picks = Object.entries(value.tasks).map(([task, pick]) => [task, readPick(pick)] as const)
  if (!picks.every(([, pick]) => pick)) return null
  const tasks = Object.fromEntries(picks) as Record<string, ModelPick>
  return { id, name: readName(name), color: color as string, connectors: connectors as Record<string, boolean>, standard, tasks }
}

/** The file's text as a state. Anything in it that is not known throws: what is dropped here would no longer be forbidden. */
function readState(value: unknown): Stored {
  const v = value as Record<string, unknown> | null
  const array = (list: unknown) => (Array.isArray(list) ? list : [])
  const read = {
    tasks: array(v?.tasks).map(readTask),
    subsessions: v?.subsessions === true,
    autoApprove: parseAutoApprove(v?.autoApprove),
    profiles: array(v?.profiles).map(readProfile),
    projects: v?.projects,
  }
  // The readers above leave out or mend what is wrong.
  if (!isDeepStrictEqual(read, value)) throw new Error("Not the profiles")
  const state = read as Stored
  const ids = state.tasks.map((t) => t.id)
  const unique = (list: string[]) => new Set(list).size === list.length
  if (
    state.profiles.length === 0 ||
    !unique(state.profiles.map((p) => p.id)) || !unique(ids) ||
    !state.profiles.every((p) => Object.keys(p.tasks).every((id) => ids.includes(id))) ||
    !isRecord(state.projects) || !Object.values(state.projects).every((id) => typeof id === "string")
  ) {
    throw new Error("Not the profiles")
  }
  return state
}

const allOn = (connectors: string[]) => Object.fromEntries(connectors.map((id) => [id, true]))

/** One profile with the user's settings from before there were profiles: each rule is a task, with its model. */
function firstState({ autoApprove = NO_AUTO_APPROVE, subsessions = true, subsessionRules = [], lastConnector }: AppSettings, connectors: string[]): Stored {
  const standard: ModelPick = { connectorId: connectors.includes(lastConnector ?? "") ? lastConnector! : connectors[0] }
  const picks: Record<string, ModelPick> = {}
  const tasks = subsessionRules.map(({ task, instructions, ...pick }): Task => {
    const id = randomUUID()
    // Of a connector that is gone: the model for new sessions.
    if (connectors.includes(pick.connectorId)) picks[id] = pick
    return { id, name: task, ...(instructions ? { instructions } : {}) }
  })
  const first: StoredProfile = { id: randomUUID(), name: "Default", color: COLORS[1], connectors: allOn(connectors), standard, tasks: picks }
  return { tasks, subsessions, autoApprove, profiles: [first], projects: {} }
}

/** The entry with this id; throws when it is gone (another window deleted it). */
function find<T extends { id: string }>(list: T[], id: unknown, what: string): T {
  const found = list.find((entry) => entry.id === id)
  if (!found) throw new ProfileError(`This ${what} no longer exists`)
  return found
}

function newId(list: Array<{ id: string }>, id: unknown, what: string) {
  if (!isId(id)) throw new ProfileError(`A ${what} needs an id`)
  if (list.some((entry) => entry.id === id)) throw new ProfileError(`This ${what} exists already`)
  return id
}

/** The changes the UI asks for, by the type of their message. One is a single change of the file, or none. */
const CHANGES: Record<string, (state: Stored, message: Record<string, unknown>, connectors: string[]) => void> = {
  /** A profile with the model for new sessions of the first one, every connector on and no task models, with the id the UI made for it. */
  add_profile({ profiles }, message, connectors) {
    const id = newId(profiles, message.id, "profile")
    if (!readName(message.name)) throw new ProfileError("A profile needs a name")
    const color = COLORS.find((c) => !profiles.some((p) => p.color === c)) ?? COLORS[profiles.length % COLORS.length]
    const standard = structuredClone(profiles[0].standard)
    profiles.push({ id, name: readName(message.name), color, connectors: allOn(connectors), standard, tasks: {} })
  },
  /**
   * `changes`: any of `name`, `connectors`, `standard` and `tasks` (of the last three only what
   * changes; a task's null clears its model). When a connector is turned off, the model for new
   * sessions moves to the first one that is on, and the task models that used it are cleared.
   */
  update_profile({ profiles, tasks }, message, connectors) {
    const profile = find(profiles, message.id, "profile")
    const c = isRecord(message.changes) ? message.changes : {}
    const pick = (value: unknown) => {
      const read = readPick(value)
      if (!read || !connectors.includes(read.connectorId)) throw new ProfileError("Expected a model: { connectorId, model?, effort? }")
      if (!profile.connectors[read.connectorId]) throw new ProfileError(`The connector of this model is off in ${profile.name}`)
      return read
    }
    if (c.name !== undefined) {
      if (!readName(c.name)) throw new ProfileError("A profile needs a name")
      profile.name = readName(c.name)
    }
    // Those the file does not have yet, too: a connector that is turned on does not turn on others.
    const known = Object.fromEntries(connectors.map((id) => [id, isOn(profile, id)]))
    profile.connectors = { ...profile.connectors, ...known }
    if (c.connectors !== undefined) {
      const switches = isRecord(c.connectors) ? Object.entries(c.connectors) : []
      if (switches.length === 0 || !switches.every(([id, on]) => connectors.includes(id) && typeof on === "boolean")) {
        throw new ProfileError("Expected connectors: { connectorId: true or false }")
      }
      for (const [id, on] of switches) profile.connectors[id] = on as boolean
      const first = connectors.find((id) => profile.connectors[id])
      if (!first) throw new ProfileError(`${profile.name} needs a connector that is on`)
      if (!profile.connectors[profile.standard.connectorId]) profile.standard = { connectorId: first }
      for (const [id, of] of Object.entries(profile.tasks)) if (!profile.connectors[of.connectorId]) delete profile.tasks[id]
    }
    if (c.standard !== undefined) profile.standard = pick(c.standard)
    if (isRecord(c.tasks)) {
      for (const [id, value] of Object.entries(c.tasks)) {
        const task = find(tasks, id, "task")
        if (value === null) delete profile.tasks[task.id]
        else profile.tasks[task.id] = pick(value)
      }
    }
  },
  remove_profile(state, message) {
    const profile = find(state.profiles, message.id, "profile")
    if (profile === state.profiles[0]) throw new ProfileError(`${profile.name} stays, as projects without a chosen profile use it`)
    if (Object.values(state.projects).includes(profile.id)) throw new ProfileError(`Projects use the profile ${profile.name}`)
    state.profiles = state.profiles.filter((p) => p !== profile)
  },
  /** What all profiles share: any of `subsessions` and `autoApprove`. */
  update_shared(state, message) {
    const c = isRecord(message.changes) ? message.changes : {}
    if (c.autoApprove !== undefined) {
      const rules = parseAutoApprove(c.autoApprove)
      if (!rules) throw new ProfileError("Expected autoApprove: { kinds: [...], mcp: { connectorId: [...] } }")
      state.autoApprove = rules
    }
    if (typeof c.subsessions === "boolean") state.subsessions = c.subsessions
  },
  /** A task without a name, and without a model in any profile. */
  add_task({ tasks }, message) {
    if (tasks.length >= MAX_TASKS) throw new ProfileError(`At most ${MAX_TASKS} tasks`)
    tasks.push({ id: newId(tasks, message.id, "task"), name: "" })
  },
  /** `changes`: any of `name` and `instructions`. */
  update_task({ tasks }, message) {
    const task = find(tasks, message.id, "task")
    const c = isRecord(message.changes) ? message.changes : {}
    Object.assign(task, readTask({ ...task, ...c, id: task.id }))
    if (c.instructions === "") delete task.instructions
  },
  remove_task(state, message) {
    const task = find(state.tasks, message.id, "task")
    state.tasks = state.tasks.filter((t) => t !== task)
    for (const profile of state.profiles) delete profile.tasks[task.id]
  },
}

/**
 * The profiles, what they share and which one each project has, in one JSON file. Like the settings: the file is
 * read again for every change, writes are atomic and in order, readable only by the user. Unlike
 * them, a file that is missing, or with anything in it that cannot be read, is an error and not an
 * empty one, and is never overwritten: what it forbids stays forbidden. Only the first start of the
 * server makes it (`init`).
 */
export class ProfileStore {
  private writing: Promise<unknown> = Promise.resolve()
  /** Why the first start could not make the profiles. */
  private failed: string | null = null
  private readonly listeners = new Set<(state: ProfileState) => void>()

  constructor(
    private readonly connectors: Array<{ id: string }>,
    private readonly settings: SettingsStore,
    private readonly file: string = DEFAULT_PROFILES_FILE
  ) {}

  /** There once was a file (`init`). Its own file: an older Tango drops what it does not know from the settings. */
  private get madeFile() {
    return `${this.file}.made`
  }

  /**
   * At the start of the server, before anything uses the profiles: the first time ever, makes one
   * profile from the user's settings from before there were profiles.
   */
  async init() {
    try {
      if (!(await exists(this.file))) {
        if (await exists(this.madeFile)) return
        const temp = await this.writeTemp(firstState(await this.settings.read(), this.connectors.map((c) => c.id)))
        // Not over the file of another server that starts now.
        await link(temp, this.file).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "EEXIST") throw error
        })
        await rm(temp, { force: true })
      }
      await writeFile(this.madeFile, "", { mode: 0o600 })
    } catch (error) {
      this.failed = `The profiles could not be made: ${error instanceof Error ? error.message : String(error)}`
      console.error(this.failed)
    }
  }

  /** Everything, after the changes that are being made; throws a ProfileError when it is not known: then nothing is allowed. */
  async get(): Promise<ProfileState> {
    await this.writing
    return this.withConnectors(await this.read())
  }

  /** What each profile allows. This is the only place that works it out. */
  private withConnectors(state: Stored): ProfileState {
    const allowed = (profile: StoredProfile) => this.connectors.map((c) => c.id).filter((id) => isOn(profile, id))
    return { ...state, profiles: state.profiles.map((p) => ({ ...p, connectors: allowed(p) })) }
  }

  private async read(): Promise<Stored> {
    let text: string
    try {
      text = await readFile(this.file, "utf8")
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new ProfileError(`Could not read the profiles in ${this.file}`)
      throw new ProfileError(
        this.failed ??
          `The profiles in ${this.file} are gone, so no connector is allowed. Put the file back, or delete ${this.madeFile} and start Tango again to begin with a new profile`
      )
    }
    try {
      return readState(JSON.parse(text))
    } catch {
      throw new ProfileError(`Could not read the profiles in ${this.file}`)
    }
  }

  private async writeTemp(state: Stored) {
    await mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 })
    const temp = `${this.file}.${process.pid}.tmp`
    await writeFile(temp, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 })
    return temp
  }

  /** Reads, changes and writes the state in one go (in order with other changes); `edit` may stop it with a question. */
  private async change(edit: (state: Stored, before: Stored) => Promise<ProfileQuestion | void> | void): Promise<ProfileQuestion | null> {
    const write = async () => {
      const before = await this.read()
      const state = structuredClone(before)
      const question = await edit(state, before)
      if (question) return { question }
      await rename(await this.writeTemp(state), this.file)
      return { state: this.withConnectors(state) }
    }
    const done = this.writing.then(write, write)
    this.writing = done.catch(() => {})
    const { state, question } = await done
    if (state) for (const listener of this.listeners) listener(state)
    return question ?? null
  }

  /** Whether a message of the UI asks for a change that `apply` makes. */
  changes(message: Record<string, unknown>) {
    return typeof message.type === "string" && Object.hasOwn(CHANGES, message.type)
  }

  /**
   * Makes the change that a message of the UI asks for (CHANGES). One that
   * blocks sessions is not made until the message says `confirmed`: the answer
   * is then what to ask the user.
   */
  apply(message: Record<string, unknown>, sessions: () => Promise<StoredSession[]>): Promise<ProfileQuestion | null> {
    return this.change(async (state, before) => {
      CHANGES[String(message.type)](state, message, this.connectors.map((c) => c.id))
      if (message.confirmed === true) return
      const allows = (of: ProfileState, s: StoredSession) => refusalOf(of, s.cwd, { id: s.connectorId, name: "" }) === null
      const [was, will] = [this.withConnectors(before), this.withConnectors(state)]
      const stopped = (await sessions()).filter((s) => !s.archived && allows(was, s) && !allows(will, s))
      if (stopped.length === 0) return
      return {
        sessions: stopped.length,
        connectors: [...new Set(stopped.map((s) => s.connectorId))],
      }
    })
  }

  /** Chooses the profile of the project in `root`. */
  choose(root: string, id: unknown) {
    return this.change((state) => {
      state.projects[root] = find(state.profiles, id, "profile").id
    })
  }

  /** Before a project is made: with several profiles, one has to be chosen. */
  async checkChoice(id: unknown) {
    const { profiles } = await this.get()
    if (id !== undefined) find(profiles, id, "profile")
    else if (profiles.length > 1) throw new ProfileError("Choose a profile for the project")
  }

  /** The project in `root` was deleted. */
  async forget(root: string) {
    if (Object.hasOwn((await this.get()).projects, root)) await this.change(({ projects }) => void delete projects[root])
  }

  /** Calls `listener` after every change; returns a function that stops it. */
  subscribe(listener: (state: ProfileState) => void) {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
}
