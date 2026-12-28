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

/** A kind of work that agents give to a subsession; each profile has its own. */
export interface Task {
  id: string
  name: string
  instructions?: string
  /** The model for this task in the profile; without one the profile's `standard`. */
  pick?: ModelPick
}

/** The starred models or agent configs by connector id. */
export type Favourites = Record<string, string[]>

/** Everything the projects that have it use: connectors, models, tasks, permissions and stars. */
interface StoredProfile {
  id: string
  name: string
  color: string
  /** Which connectors are on, by id. Every change stores them all; see `isOn` for one that is not in it. */
  connectors: Record<string, boolean>
  /** For new sessions. */
  standard: ModelPick
  /** Agents are told they can start subsessions. */
  subsessions: boolean
  tasks: Task[]
  /** Permission requests Tango answers itself (auto-approve.ts). */
  autoApprove: AutoApprove
  favouriteModels: Favourites
  favouriteAgents: Favourites
}

export interface Profile extends Omit<StoredProfile, "connectors"> {
  /** Ids of the connectors that are on: only these may be used in its projects. */
  connectors: string[]
}

/** What profiles.json has. */
interface Stored<P = StoredProfile> {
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
 * The profile's tasks with the model it has for each, else its model for new sessions. A model
 * that its connector does not offer any more (`offered`: the lists as last reported) gives the
 * default one of the same connector.
 */
export function rulesOf(profile: Profile, offered: ModelLists): SubsessionRule[] {
  return profile.tasks.map(({ name, instructions, pick }) => ({
    task: name,
    ...known(pick ?? profile.standard, offered),
    ...(instructions ? { instructions } : {}),
  }))
}

export type ModelLists = Record<string, { choices: Array<{ id: string }> } | undefined>
/** Whether the model of the pick is offered, as far as it is known. */
const offers = (pick: ModelPick, offered: ModelLists) => known(pick, offered) === pick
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
  const pick = value.pick === undefined ? undefined : readPick(value.pick)
  if (pick === null) return null
  return { id: value.id, name: text(value.name, 200), ...(instructions ? { instructions } : {}), ...(pick ? { pick } : {}) }
}

/** Starred ids by connector id, without the empty lists; null: not in that shape. */
function readFavourites(value: unknown): Favourites | null {
  if (!isRecord(value)) return null
  const favourites: Favourites = {}
  for (const [id, ids] of Object.entries(value)) {
    if (!Array.isArray(ids)) return null
    const kept = [...new Set(ids.filter((m): m is string => typeof m === "string"))]
    if (kept.length > 0) favourites[id] = kept
  }
  return favourites
}

/** The profile as the file has it before there were tasks in each (shared `tasks`, a pick per task id), or null. */
function readOldProfile(value: unknown): OldProfile | null {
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
type OldProfile = Omit<StoredProfile, "tasks" | "subsessions" | "autoApprove" | "favouriteModels" | "favouriteAgents"> & { tasks: Record<string, ModelPick> }

function readProfile(value: unknown): StoredProfile | null {
  if (!isRecord(value) || !Array.isArray(value.tasks) || !isRecord(value.connectors)) return null
  const { id, name, color, connectors } = value
  const standard = readPick(value.standard)
  const autoApprove = parseAutoApprove(value.autoApprove)
  const [favouriteModels, favouriteAgents] = [readFavourites(value.favouriteModels), readFavourites(value.favouriteAgents)]
  const tasks = value.tasks.map(readTask)
  if (!standard || !autoApprove || !favouriteModels || !favouriteAgents || typeof value.subsessions !== "boolean") return null
  if (!Object.values(connectors).every((on) => typeof on === "boolean") || tasks.some((t) => !t)) return null
  if (typeof id !== "string" || !id || !readName(name) || !COLORS.some((c) => c === color)) return null
  return {
    id, name: readName(name), color: color as string, connectors: connectors as Record<string, boolean>, standard,
    subsessions: value.subsessions, tasks: tasks as Task[], autoApprove, favouriteModels, favouriteAgents,
  }
}

/** Where the file's profiles are from, and the stars of the settings that old profiles get. */
const isOld = (value: unknown) => isRecord(value) && Array.isArray(value.tasks)

/**
 * A file from before every profile had its own tasks, switch, rules and stars: each profile gets a copy of the
 * shared tasks with its own model for each (none: its standard) and the shared switch and rules, and the
 * settings' stars. Anything in it that is not known throws, like in `readState`.
 */
function upgrade(value: unknown, { favouriteModels = {}, favouriteAgents = {} }: AppSettings): Stored {
  const v = value as Record<string, unknown>
  const array = (list: unknown) => (Array.isArray(list) ? list : [])
  const old = {
    tasks: array(v.tasks).map((t) => readOldTask(t)),
    subsessions: v.subsessions === true,
    autoApprove: parseAutoApprove(v.autoApprove),
    profiles: array(v.profiles).map(readOldProfile),
    projects: v.projects,
  }
  // The same check as `readState`: what the readers leave out or mend is not the file.
  if (!isDeepStrictEqual(old, value) || !old.autoApprove || old.profiles.some((p) => !p)) throw new Error("Not the profiles")
  const [models, agents] = [readFavourites(favouriteModels) ?? {}, readFavourites(favouriteAgents) ?? {}]
  const shared = old.tasks as Array<Omit<Task, "pick">>
  const profiles = (old.profiles as OldProfile[]).map(({ tasks: picks, ...profile }): StoredProfile => ({
    ...profile,
    subsessions: old.subsessions,
    tasks: shared.map((task) => ({ ...task, ...(Object.hasOwn(picks, task.id) ? { pick: picks[task.id] } : {}) })),
    autoApprove: structuredClone(old.autoApprove!),
    favouriteModels: structuredClone(models),
    favouriteAgents: structuredClone(agents),
  }))
  // The old reader's checks: its picks name tasks that are there.
  if (!(old.profiles as OldProfile[]).every((p) => Object.keys(p.tasks).every((id) => shared.some((t) => t.id === id)))) throw new Error("Not the profiles")
  return checked({ profiles, projects: old.projects as Record<string, string> })
}
const readOldTask = (value: unknown) => {
  if (isRecord(value) && value.pick !== undefined) return null
  return readTask(value)
}

/** The file's text as a state. Anything in it that is not known throws: what is dropped here would no longer be forbidden. */
function readState(value: unknown): Stored {
  const v = value as Record<string, unknown> | null
  const array = (list: unknown) => (Array.isArray(list) ? list : [])
  const read = { profiles: array(v?.profiles).map(readProfile), projects: v?.projects }
  // The readers above leave out or mend what is wrong.
  if (!isDeepStrictEqual(read, value)) throw new Error("Not the profiles")
  return checked(read as Stored)
}

function checked(state: Stored): Stored {
  const unique = (list: string[]) => new Set(list).size === list.length
  if (
    state.profiles.length === 0 ||
    !unique(state.profiles.map((p) => p.id)) ||
    !state.profiles.every((p) => unique(p.tasks.map((t) => t.id))) ||
    !isRecord(state.projects) || !Object.values(state.projects).every((id) => typeof id === "string")
  ) {
    throw new Error("Not the profiles")
  }
  return state
}

const allOn = (connectors: string[]) => Object.fromEntries(connectors.map((id) => [id, true]))

/** One profile with the user's settings from before there were profiles: each rule is a task, with its model. */
function firstState(
  { autoApprove = NO_AUTO_APPROVE, subsessions = true, subsessionRules = [], lastConnector, favouriteModels = {}, favouriteAgents = {} }: AppSettings,
  connectors: string[]
): Stored {
  const standard: ModelPick = { connectorId: connectors.includes(lastConnector ?? "") ? lastConnector! : connectors[0] }
  const tasks = subsessionRules.map(({ task, instructions, ...pick }): Task => ({
    id: randomUUID(),
    name: task,
    ...(instructions ? { instructions } : {}),
    // Of a connector that is gone: the model for new sessions.
    ...(connectors.includes(pick.connectorId) ? { pick } : {}),
  }))
  const first: StoredProfile = {
    id: randomUUID(), name: "Default", color: COLORS[1], connectors: allOn(connectors), standard,
    subsessions, tasks, autoApprove, favouriteModels: readFavourites(favouriteModels) ?? {}, favouriteAgents: readFavourites(favouriteAgents) ?? {},
  }
  return { profiles: [first], projects: {} }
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

/** What a change may need to know. */
interface Context {
  /** The ids of all connectors. */
  connectors: string[]
  /** The models the connectors offer (only filled for the changes that need it). */
  offered: ModelLists
}

/** The changes the UI asks for, by the type of their message. One is a single change of the file, or none. */
const CHANGES: Record<string, (state: Stored, message: Record<string, unknown>, context: Context) => void> = {
  /** A profile with the model for new sessions of the first one, every connector on, subsessions off and no tasks, rules or stars, with the id the UI made for it. */
  add_profile({ profiles }, message, { connectors }) {
    const id = newId(profiles, message.id, "profile")
    if (!readName(message.name)) throw new ProfileError("A profile needs a name")
    const color = COLORS.find((c) => !profiles.some((p) => p.color === c)) ?? COLORS[profiles.length % COLORS.length]
    const standard = structuredClone(profiles[0].standard)
    profiles.push({
      id, name: readName(message.name), color, connectors: allOn(connectors), standard,
      subsessions: false, tasks: [], autoApprove: structuredClone(NO_AUTO_APPROVE), favouriteModels: {}, favouriteAgents: {},
    })
  },
  /**
   * `changes`: any of `name`, `connectors`, `standard`, `subsessions`, `autoApprove`, `favouriteModels` and
   * `favouriteAgents` (of `connectors`, only what changes). When a connector is turned off, the model for new
   * sessions moves to the first one that is on, and the task models that used it are cleared.
   */
  update_profile({ profiles }, message, { connectors }) {
    const profile = find(profiles, message.id, "profile")
    const c = isRecord(message.changes) ? message.changes : {}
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
      for (const task of profile.tasks) if (task.pick && !profile.connectors[task.pick.connectorId]) delete task.pick
    }
    if (c.standard !== undefined) profile.standard = pickOf(profile, c.standard, connectors)
    if (c.autoApprove !== undefined) {
      const rules = parseAutoApprove(c.autoApprove)
      if (!rules) throw new ProfileError("Expected autoApprove: { kinds: [...], mcp: { connectorId: [...] } }")
      profile.autoApprove = rules
    }
    if (c.subsessions !== undefined) {
      if (typeof c.subsessions !== "boolean") throw new ProfileError("Expected subsessions: true or false")
      profile.subsessions = c.subsessions
    }
    for (const key of ["favouriteModels", "favouriteAgents"] as const) {
      if (c[key] === undefined) continue
      const stars = readFavourites(c[key])
      if (!stars) throw new ProfileError(`Expected ${key}: { connectorId: [ids] }`)
      profile[key] = stars
    }
  },
  remove_profile(state, message) {
    const profile = find(state.profiles, message.id, "profile")
    if (profile === state.profiles[0]) throw new ProfileError(`${profile.name} stays, as projects without a chosen profile use it`)
    if (Object.values(state.projects).includes(profile.id)) throw new ProfileError(`Projects use the profile ${profile.name}`)
    state.profiles = state.profiles.filter((p) => p !== profile)
  },
  /** A task without a name, and without a model, in the profile `profileId`. */
  add_task({ profiles }, message) {
    const { tasks } = find(profiles, message.profileId, "profile")
    if (tasks.length >= MAX_TASKS) throw new ProfileError(`At most ${MAX_TASKS} tasks`)
    tasks.push({ id: newId(tasks, message.id, "task"), name: "" })
  },
  /** `changes`: any of `name`, `instructions` and `pick` (a model; null: same as new sessions). */
  update_task({ profiles }, message, { connectors }) {
    const profile = find(profiles, message.profileId, "profile")
    const task = find(profile.tasks, message.id, "task")
    const c = isRecord(message.changes) ? message.changes : {}
    const { pick, ...own } = c
    Object.assign(task, { ...readTask({ ...task, ...own, id: task.id }), pick: task.pick })
    if (c.instructions === "") delete task.instructions
    if (pick === null) delete task.pick
    else if (pick !== undefined) task.pick = pickOf(profile, pick, connectors)
    if (!task.pick) delete task.pick
  },
  remove_task({ profiles }, message) {
    const profile = find(profiles, message.profileId, "profile")
    const task = find(profile.tasks, message.id, "task")
    profile.tasks = profile.tasks.filter((t) => t !== task)
  },
  /**
   * Copies tasks of other profiles (`from`: { profileId, taskId }) into the profile `profileId`, as new tasks.
   * A task whose connector is off in the profile, or whose model is not offered, gets the profile's model for new
   * sessions. A name that the profile has gets " (2)", or the next free number.
   */
  import_tasks({ profiles }, message, { offered }) {
    const target = find(profiles, message.profileId, "profile")
    if (!Array.isArray(message.from) || message.from.length === 0) throw new ProfileError("Expected from: [{ profileId, taskId }]")
    const copies = message.from.map((entry: unknown) => {
      const from = isRecord(entry) ? entry : {}
      const source = find(profiles, from.profileId, "profile")
      return { source, task: find(source.tasks, from.taskId, "task") }
    })
    if (target.tasks.length + copies.length > MAX_TASKS) throw new ProfileError(`At most ${MAX_TASKS} tasks`)
    for (const { source, task } of copies) {
      const wanted = task.pick ?? source.standard
      const usable = target.connectors[wanted.connectorId] === true && offers(wanted, offered)
      const own = (name: string) => target.tasks.some((t) => t.name === name)
      let name = task.name
      for (let n = 2; name !== "" && own(name); n++) name = `${task.name.slice(0, 200 - ` (${n})`.length)} (${n})`
      target.tasks.push({
        id: randomUUID(), name, ...(task.instructions ? { instructions: task.instructions } : {}),
        pick: structuredClone(usable ? wanted : target.standard),
      })
    }
  },
}

/** A model of the UI for a profile; throws when it is not one, or its connector is off in the profile. */
function pickOf(profile: StoredProfile, value: unknown, connectors: string[]) {
  const read = readPick(value)
  if (!read || !connectors.includes(read.connectorId)) throw new ProfileError("Expected a model: { connectorId, model?, effort? }")
  if (!profile.connectors[read.connectorId]) throw new ProfileError(`The connector of this model is off in ${profile.name}`)
  return read
}

/**
 * The profiles, with all of their settings, and which one each project has, in one JSON file. Like the settings: the file is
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
      // A file in the old shape is written in the new one now; one that cannot be read stays as it is.
      await this.get().catch(() => {})
    } catch (error) {
      this.failed = `The profiles could not be made: ${error instanceof Error ? error.message : String(error)}`
      console.error(this.failed)
    }
  }

  /** Everything, after the changes that are being made; throws a ProfileError when it is not known: then nothing is allowed. */
  async get(): Promise<ProfileState> {
    await this.writing
    const { state, old } = await this.readFile()
    // Written once in the new shape; the change reads it again.
    if (old) await this.change(() => {})
    return this.withConnectors(old ? await this.read() : state)
  }

  /** What each profile allows. This is the only place that works it out. */
  private withConnectors(state: Stored): ProfileState {
    const allowed = (profile: StoredProfile) => this.connectors.map((c) => c.id).filter((id) => isOn(profile, id))
    return { ...state, profiles: state.profiles.map((p) => ({ ...p, connectors: allowed(p) })) }
  }

  private async read(): Promise<Stored> {
    return (await this.readFile()).state
  }

  /** The file as a state; `old`: it has the shape from before every profile had its own tasks, switch, rules and stars. */
  private async readFile(): Promise<{ state: Stored; old: boolean }> {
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
      const json: unknown = JSON.parse(text)
      if (!isOld(json)) return { state: readState(json), old: false }
      return { state: upgrade(json, await this.settings.get()), old: true }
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
  apply(
    message: Record<string, unknown>,
    sessions: () => Promise<StoredSession[]>,
    /** The models the connectors offer, for the changes that need it. */
    offered?: () => Promise<ModelLists>
  ): Promise<ProfileQuestion | null> {
    return this.change(async (state, before) => {
      const lists = message.type === "import_tasks" && offered ? await offered() : {}
      CHANGES[String(message.type)](state, message, { connectors: this.connectors.map((c) => c.id), offered: lists })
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
