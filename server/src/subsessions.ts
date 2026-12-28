/**
 * Subsessions: a session's agent starts a session of any connector with the `tango` command
 * (server/bin/tango.mjs) and is sent its last reply when it is done. This file has what is not
 * about one connection: the session keys, the command and instructions files, the notes.
 */
import { randomBytes } from "node:crypto"
import { chmod, mkdir, readdir, rm, writeFile } from "node:fs/promises"
import path from "node:path"

/** A task and the agent that does it: for the instructions, and in the settings from before there were profiles. */
export interface SubsessionRule {
  /** When it applies, in the user's words ("code review"). */
  task: string
  connectorId: string
  /** The connector's default without one. */
  model?: string
  effort?: string
  instructions?: string
}

/** At most this many subsessions of one session work at a time. */
export const MAX_RUNNING_SUBSESSIONS = 5

const MAX_RULES = 50

export function readRules(value: unknown): SubsessionRule[] | undefined {
  if (!Array.isArray(value)) return undefined
  const text = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "")
  return value.slice(0, MAX_RULES).flatMap((item) => {
    const v = (item ?? {}) as Record<string, unknown>
    const rule: SubsessionRule = { task: text(v.task, 200), connectorId: text(v.connectorId, 100) }
    if (!rule.connectorId) return []
    for (const key of ["model", "effort"] as const) if (text(v[key], 200)) rule[key] = text(v[key], 200)
    if (text(v.instructions, 4000)) rule.instructions = text(v.instructions, 4000)
    return [rule]
  })
}

/** What a session's key lets its agent do. */
export interface SubsessionOwner {
  run(request: {
    action: "spawn" | "send"
    target: string
    text: string
    model?: string
    effort?: string
  }): Promise<string>
}

/** The files the agents use, and the keys by which they say which session they are. */
export class SubsessionHub {
  /** Set once the server listens. */
  port = 0
  private readonly owners = new Map<string, SubsessionOwner>()
  private writing: Promise<unknown> = Promise.resolve()
  /** The command agents run. */
  readonly command: string

  constructor(private readonly dir: string) {
    this.command = path.join(dir, process.platform === "win32" ? "tango.cmd" : "tango")
  }

  /** The instructions that agents in the projects of a profile read. */
  doc(profileId: string) {
    return path.join(this.dir, `subsessions-${profileId}.md`)
  }

  register(owner: SubsessionOwner) {
    const key = `${this.port}.${randomBytes(18).toString("base64url")}`
    this.owners.set(key, owner)
    return key
  }

  unregister(key: string) {
    this.owners.delete(key)
  }

  ownerOf(key: string) {
    return this.owners.get(key)
  }

  /** Writes the command and each profile's instructions (again when a profile changed): only its own connectors and tasks. */
  write(
    connectors: Array<{ id: string; name: string }>,
    of: () => Promise<Array<{ id: string; connectors: string[]; rules: SubsessionRule[] }>>
  ) {
    const write = async () => {
      const profiles = await of()
      await mkdir(this.dir, { recursive: true, mode: 0o700 })
      const script = path.resolve(import.meta.dirname, "../bin/tango.mjs")
      // ELECTRON_RUN_AS_NODE: in the app, process.execPath is Electron (ignored by Node).
      const launcher =
        process.platform === "win32"
          ? `@set ELECTRON_RUN_AS_NODE=1\r\n@"${process.execPath}" "${script}" %*\r\n`
          : `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec ${quote(process.execPath)} ${quote(script)} "$@"\n`
      await writeFile(this.command, launcher)
      await chmod(this.command, 0o700)
      const docs = new Set(profiles.map((p) => this.doc(p.id)))
      for (const { id, connectors: allowed, rules } of profiles) {
        await writeFile(this.doc(id), instructions(this.command, connectors.filter((c) => allowed.includes(c.id)), rules))
      }
      // Of deleted profiles. Not subsessions.md: agents of an older Tango that still runs read it.
      for (const name of await readdir(this.dir)) {
        const file = path.join(this.dir, name)
        if (/^subsessions-.+\.md$/.test(name) && !docs.has(file)) await rm(file, { force: true })
      }
    }
    const done = this.writing.then(write, write)
    this.writing = done.catch(() => {})
    return done
  }

  /** Waits for a write under way (the note names the files). */
  written() {
    return this.writing
  }
}

const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`
const shown = (file: string) => (/^[\w./-]+$/.test(file) ? file : quote(file))

function instructions(command: string, connectors: Array<{ id: string; name: string }>, rules: SubsessionRule[]) {
  const tasks = rules.filter((r) => r.task.trim())
  return `# Subsessions

A subsession is a session of another agent that works next to yours, in the same folder. The user
sees it in Tango. Start one with your session key (it is in the note that named this file):

    ${shown(command)} --session <key> spawn <connector> [--model <model>] [--effort <level>] '<prompt>'
    ${shown(command)} --session <key> send <subsession id> '<follow-up>'

- Connectors: ${connectors.map((c) => `\`${c.id}\` (${c.name})`).join(", ")}.
- Put the prompt in single quotes (write a ' inside it as '\\''). Run the command on its own,
  without pipes or other commands, so the user is not asked to approve it.
- The subsession has not seen your conversation: say what to do, which files, and what to report.
- The command returns at once. Do not wait or poll: go on with other work or end your turn. Its
  last reply reaches you as a new message.
- Both sessions share the files. Do not edit what a subsession is working on.
- A subsession cannot start subsessions.
${
  tasks.length === 0
    ? ""
    : `\n## The user's rules\n\nDo these tasks in a subsession with the settings given.\n${tasks
        .map(
          (r) =>
            `\n### ${r.task.trim()}\n\n- connector: \`${r.connectorId}\`\n` +
            (r.model ? `- \`--model ${r.model}\`\n` : "") +
            (r.effort ? `- \`--effort ${r.effort}\`\n` : "") +
            (r.instructions ? `\n${r.instructions.trim()}\n` : "")
        )
        .join("")}`
}`
}

const plain = (text: string) => text.replaceAll("<", "‹")

/** The note put before a prompt: the instructions file, the session's key, and the names of the user's tasks. */
export function subsessionNote(doc: string, key: string, names: string[]) {
  const tasks = names.map((name) => plain(name.trim().replace(/\s+/g, " "))).filter(Boolean)
  const when =
    tasks.length === 0
      ? "To run another agent in a subsession,"
      : `Do these tasks in a subsession: ${tasks.join("; ")}. Before you start any subsession,`
  return `<tango-context>${when} read ${doc} first. Your session key is ${key}.</tango-context>\n\n`
}

export type ReportStatus = "done" | "stopped" | "failed" | "closed"

export interface Report {
  id: string
  connectorId: string
  title: string
  status: ReportStatus
  /** The user wrote in the subsession while it worked on the task. */
  userJoined: boolean
}

const MAX_REPORT_CHARS = 40_000

/** The message that tells a session how a subsession ended (read back by web/src/lib/agent.ts). */
export function reportNote(report: Report, body: string) {
  const text = body.length > MAX_REPORT_CHARS ? `${body.slice(0, MAX_REPORT_CHARS)}\n[cut off]` : body
  return `<tango-context>Subsession report ${plain(JSON.stringify(report))}\n${plain(text)}\n</tango-context>\n\n`
}

/**
 * Whether a shell command only runs Tango's command (so it needs no approval): the command and
 * its arguments, with nothing the shell would run or expand besides.
 */
export function isTangoCommand(line: string, command: string) {
  if (process.platform === "win32") return false
  const words: string[] = []
  let word: string | null = null
  let quoted: "'" | '"' | null = null
  for (let i = 0; i < line.trim().length; i++) {
    const c = line.trim()[i]
    if (quoted === "'") {
      if (c === "'") quoted = null
      else word += c
    } else if (c === "$" || c === "`") {
      return false
    } else if (c === "\\") {
      const next = line.trim()[++i]
      if (next === undefined || next === "\n") return false
      // Inside double quotes a backslash stays, unless it escapes these.
      word = (word ?? "") + (quoted === '"' && next !== '"' && next !== "\\" ? c + next : next)
    } else if (quoted === '"') {
      if (c === '"') quoted = null
      else word += c
    } else if (c === "'" || c === '"') {
      quoted = c
      word ??= ""
    } else if (c === " " || c === "\t") {
      if (word !== null) words.push(word)
      word = null
    } else if (";&|<>()\n\r{}*?[]~#".includes(c)) {
      return false
    } else {
      word = (word ?? "") + c
    }
  }
  if (quoted) return false
  if (word !== null) words.push(word)
  return words[0] === command
}
