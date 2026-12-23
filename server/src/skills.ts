import { readdirSync, readFileSync } from "node:fs"
import { cp, lstat, mkdir, readdir, readFile, readlink, realpath, rename, rm, stat, symlink, unlink } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import trash from "trash"

import type { Connector } from "./connectors.js"

/** The folder of the skill library, in the projects folder (a blank project cannot take its name). */
export const SKILLS_DIR = "_skills"

/**
 * A skill as one connector sees it. `on`: a link to the library's skill is in the connector's own
 * skills folder. `own`: something else of that name is there (the user's folder or link). `via`:
 * not there, but the connector also reads another folder that has it. `off`: none of these.
 */
export type SkillState = { state: "on" | "own" | "off" } | { state: "via"; folder: string }

export interface Skill {
  /** The skill's folder name. */
  name: string
  description: string
  /** Its SKILL.md: the library's, or else the first one found. */
  file: string
  inLibrary: boolean
  /** By connector id; only connectors that have skills. */
  connectors: Record<string, SkillState>
}

export class SkillError extends Error {}

const NAME = /^[^./\\][^/\\]{0,99}$/

const exists = (file: string) => lstat(file).then(() => true, () => false)
const hasSkill = (dir: string) => stat(path.join(dir, "SKILL.md")).then((s) => s.isFile(), () => false)
const real = (file: string) => realpath(file).catch(() => null)

/** The skills (folders with a SKILL.md, also through links) of a folder, by name. */
async function skillsIn(dir: string) {
  const entries = await readdir(dir).catch(() => [] as string[])
  const names: string[] = []
  for (const name of entries) if (NAME.test(name) && (await hasSkill(path.join(dir, name)))) names.push(name)
  return names
}

/** The names of the skills of a folder as OpenCode knows them (front matter, else the folder's). */
function skillNamesSync(dir: string) {
  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return []
  }
  return entries.flatMap((entry) => {
    try {
      const text = readFileSync(path.join(dir, entry, "SKILL.md"), "utf8")
      const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? ""
      const name = /^name:\s*(["']?)(.+?)\1\s*$/m.exec(front)?.[2]
      return [name ?? entry]
    } catch {
      return []
    }
  })
}

/**
 * The environment that denies OpenCode the skills of the folders in `hides` that its own folder
 * does not have, by name (a repository's skill of such a name is denied too). Its own setting for
 * this, OPENCODE_DISABLE_CLAUDE_CODE_SKILLS, would also hide every repository's .claude/skills.
 * Read when its process starts, so without waiting.
 */
export function hiddenSkillsEnv(
  skills: { dir: string; hides?: string[] },
  env: NodeJS.ProcessEnv = process.env,
  homeDir: string = os.homedir()
): Record<string, string> {
  if (!skills.hides) return {}
  const expand = (folder: string) =>
    folder === "~" || folder.startsWith("~/") ? path.join(homeDir, folder.slice(1)) : folder
  const own = new Set(skillNamesSync(expand(skills.dir)))
  const hidden = skills.hides.flatMap((f) => skillNamesSync(expand(f))).filter((name) => !own.has(name))
  if (hidden.length === 0) return {}
  // Added to what the user's environment passes already.
  let config: { permission?: unknown } = {}
  try {
    config = JSON.parse(env.OPENCODE_CONFIG_CONTENT || "{}")
  } catch {
    // Not JSON: OpenCode could not read it either.
  }
  const permission = typeof config.permission === "object" && config.permission ? (config.permission as { skill?: unknown }) : {}
  const skill = typeof permission.skill === "object" && permission.skill ? permission.skill : {}
  const denied = Object.fromEntries(hidden.map((name) => [name, "deny"]))
  return {
    OPENCODE_CONFIG_CONTENT: JSON.stringify({ ...config, permission: { ...permission, skill: { ...skill, ...denied } } }),
  }
}

/** The `description` of a SKILL.md's front matter; "" if it has none. */
export function skillDescription(text: string) {
  const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1]
  if (!front) return ""
  const lines = front.split(/\r?\n/)
  const at = lines.findIndex((line) => line.startsWith("description:"))
  if (at < 0) return ""
  let value = lines[at].slice("description:".length).trim()
  // A block ("|", ">") or a plain value that goes on in indented lines.
  const rest: string[] = []
  for (const line of lines.slice(at + 1)) {
    if (!/^\s+\S/.test(line)) break
    rest.push(line.trim())
  }
  if (/^[|>][-+]?$/.test(value)) value = ""
  value = [value, ...rest].filter(Boolean).join(" ")
  const quoted = /^(["'])([\s\S]*)\1$/.exec(value)
  return (quoted ? quoted[2] : value).slice(0, 500)
}

/**
 * The skill library and the links to it in each connector's own skills folder. The folders are
 * the state (nothing else is stored), so the page shows what the agents really load, also what
 * was changed outside Tango. Changes are made one at a time.
 */
export class SkillStore {
  private writing: Promise<unknown> = Promise.resolve()
  private readonly listeners = new Set<(connectorIds: string[]) => void>()
  private readonly connectors: Array<Connector & { skills: NonNullable<Connector["skills"]> }>

  constructor(
    /** The library's folder now (the projects folder is an app setting). */
    private readonly libraryDir: () => Promise<string>,
    connectors: Connector[],
    private readonly homeDir: string = os.homedir(),
    private readonly discard: (folder: string) => Promise<unknown> = (folder) => trash(folder, { glob: false })
  ) {
    this.connectors = connectors.filter(
      (c): c is Connector & { skills: NonNullable<Connector["skills"]> } => c.skills !== undefined
    )
  }

  private expand(folder: string) {
    return folder === "~" || folder.startsWith("~/") ? path.join(this.homeDir, folder.slice(1)) : folder
  }

  /** Calls `listener` with the connectors whose skills changed; returns a function that stops it. */
  subscribe(listener: (connectorIds: string[]) => void) {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private change(work: () => Promise<void>) {
    const run = async () => {
      const before = await this.loaded()
      try {
        await work()
      } finally {
        const after = await this.loaded()
        const changed = [...after].filter(([id, names]) => before.get(id) !== names).map(([id]) => id)
        if (changed.length > 0) for (const listener of this.listeners) listener(changed)
      }
    }
    const done = this.writing.then(run, run)
    this.writing = done.catch(() => {})
    return done
  }

  /** What each connector loads, as one comparable string. */
  private async loaded() {
    const skills = await this.list()
    return new Map(
      this.connectors.map((c) => {
        const names = skills.filter((s) => s.connectors[c.id].state !== "off").map((s) => s.name)
        // What its process was told to deny is part of it too.
        const hidden = hiddenSkillsEnv(c.skills, {}, this.homeDir).OPENCODE_CONFIG_CONTENT ?? ""
        return [c.id, `${names.join("\n")}\n${hidden}`]
      })
    )
  }

  async list(): Promise<Skill[]> {
    const library = await this.libraryDir()
    const realLibrary = await real(library)
    const folders = new Map<string, Set<string>>()
    const read = async (folder: string) => {
      if (!folders.has(folder)) folders.set(folder, new Set(await skillsIn(folder)))
      return folders.get(folder)!
    }
    const names = new Set(await read(library))
    for (const { skills } of this.connectors) {
      for (const folder of [skills.dir, ...(skills.alsoReads ?? [])]) {
        for (const name of await read(this.expand(folder))) names.add(name)
      }
    }
    const result: Skill[] = []
    for (const name of [...names].sort((a, b) => a.localeCompare(b))) {
      const inLibrary = folders.get(library)!.has(name)
      const found: string[] = inLibrary ? [path.join(library, name)] : []
      const states: Record<string, SkillState> = {}
      for (const { id, skills } of this.connectors) {
        const dir = this.expand(skills.dir)
        const entry = path.join(dir, name)
        if (folders.get(dir)!.has(name)) {
          found.push(entry)
          states[id] = { state: (await this.isLink(entry, name, library, realLibrary)) ? "on" : "own" }
          continue
        }
        const other = (skills.alsoReads ?? []).find((f) => folders.get(this.expand(f))!.has(name))
        if (other) found.push(path.join(this.expand(other), name))
        states[id] = other ? { state: "via", folder: other } : { state: "off" }
      }
      const file = path.join(found[0], "SKILL.md")
      const description = skillDescription(await readFile(file, "utf8").catch(() => ""))
      result.push({ name, description, file, inLibrary, connectors: states })
    }
    return result
  }

  /** Whether `entry` is a link to the library's skill of this name. */
  private async isLink(entry: string, name: string, library: string, realLibrary: string | null) {
    const target = await readlink(entry).catch(() => null)
    if (target === null) return false
    const to = path.resolve(path.dirname(entry), target)
    return to === path.join(library, name) || (realLibrary !== null && to === path.join(realLibrary, name))
  }

  private connector(id: string) {
    const connector = this.connectors.find((c) => c.id === id)
    if (!connector) throw new SkillError(`Unknown connector "${id}"`)
    return connector
  }

  private checkName(name: string) {
    if (!NAME.test(name)) throw new SkillError(`Not a skill name: ${name}`)
  }

  /** Switches a library skill on or off for a connector: makes or removes its link. */
  set(name: string, connectorId: string, enabled: boolean) {
    return this.change(async () => {
      this.checkName(name)
      const { skills, name: connectorName } = this.connector(connectorId)
      const library = await this.libraryDir()
      const entry = path.join(this.expand(skills.dir), name)
      const ours = await this.isLink(entry, name, library, await real(library))
      if (!enabled) {
        if (ours) await unlink(entry)
        else if (await exists(entry)) throw new SkillError(`${entry} is not a link Tango made; it is left alone`)
        return
      }
      if (!(await hasSkill(path.join(library, name)))) throw new SkillError(`${name} is not in the library`)
      if (ours) return
      if (await exists(entry)) throw new SkillError(`${connectorName} has a skill of its own named ${name}`)
      await mkdir(path.dirname(entry), { recursive: true })
      await symlink(path.join(library, name), entry)
    })
  }

  /** Copies a skill folder (one with a SKILL.md) into the library. */
  import(folder: string) {
    return this.change(async () => {
      const source = await real(this.expand(folder))
      if (!source || !(await hasSkill(source))) throw new SkillError(`${folder} has no SKILL.md`)
      const name = path.basename(source)
      this.checkName(name)
      const library = await this.libraryDir()
      const target = path.join(library, name)
      if (await exists(target)) throw new SkillError(`The library has a skill named ${name} already`)
      await mkdir(library, { recursive: true })
      // Copied beside it first: a failed copy leaves no half skill.
      const temp = path.join(library, `.${name}.${process.pid}.tmp`)
      try {
        await cp(source, temp, { recursive: true, verbatimSymlinks: true })
        await rename(temp, target)
      } finally {
        await rm(temp, { recursive: true, force: true })
      }
    })
  }

  /**
   * Takes a skill of a connector's folder into the library, leaving a link in its place. A folder
   * is moved; a link stays pointing where it did (the library gets a link to the same folder).
   * Other connectors' links to the same folder are pointed at the library too.
   */
  adopt(name: string, connectorId: string) {
    return this.change(async () => {
      this.checkName(name)
      const library = await this.libraryDir()
      const entry = path.join(this.expand(this.connector(connectorId).skills.dir), name)
      const source = (await hasSkill(entry)) ? await real(entry) : null
      if (!source) throw new SkillError(`${entry} is not a skill`)
      const target = path.join(library, name)
      if (await exists(target)) throw new SkillError(`The library has a skill named ${name} already`)
      // Found before anything moves: links to a moved folder would no longer resolve.
      const same: string[] = []
      for (const { skills } of this.connectors) {
        const other = path.join(this.expand(skills.dir), name)
        if (other !== entry && !same.includes(other) && (await real(other)) === source) {
          if ((await lstat(other)).isSymbolicLink()) same.push(other)
        }
      }
      await mkdir(library, { recursive: true })
      if ((await lstat(entry)).isSymbolicLink()) {
        // The entry may link to a folder that another connector has as a real one.
        await symlink(source, target)
        await unlink(entry)
      } else {
        await rename(entry, target).catch(async (error: NodeJS.ErrnoException) => {
          if (error.code !== "EXDEV") throw error
          await cp(entry, target, { recursive: true, verbatimSymlinks: true })
          await rm(entry, { recursive: true })
        })
      }
      await symlink(target, entry)
      for (const other of same) {
        await unlink(other)
        await symlink(target, other)
      }
    })
  }

  /** Removes a skill from the library and its links; a folder goes to the trash. */
  delete(name: string) {
    return this.change(async () => {
      this.checkName(name)
      const library = await this.libraryDir()
      const target = path.join(library, name)
      if (!(await exists(target))) throw new SkillError(`${name} is not in the library`)
      const realLibrary = await real(library)
      for (const { skills } of this.connectors) {
        const entry = path.join(this.expand(skills.dir), name)
        if (await this.isLink(entry, name, library, realLibrary)) await unlink(entry)
      }
      // A link (an adopted one): what it points to is the user's and stays.
      if ((await lstat(target)).isSymbolicLink()) await unlink(target)
      else await this.discard(target)
    })
  }
}
