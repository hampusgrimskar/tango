import { copyFile, mkdir, readFile, rename, writeFile } from "node:fs/promises"
import path from "node:path"
import { DATA_DIR } from "./data-dir.js"

import type { ConfigOption, MessageId, Usage } from "./acp-session.js"
import type { Worktree } from "./worktrees.js"

/** Where the sessions started in Tango are kept. */
export const DEFAULT_SESSIONS_FILE = path.join(DATA_DIR, "sessions.json")

/**
 * A session started in Tango. The agent keeps the conversation itself (history, context); this
 * is what the sidebar needs without starting the agent.
 */
export interface StoredSession {
  connectorId: string
  sessionId: string
  /** Where it opens: the folder it was created in, or the one it was last moved to. */
  cwd: string
  /** Where it was created. The agent's context names this folder (see folderNote). */
  createdIn: string
  /** The project's extra folders when it was created: its agent's context names these. */
  createdWith?: string[]
  /** From a ```title block of a reply, or the user's own; null until one of them names it. */
  title: string | null
  /** ISO 8601 time of the last turn. */
  updatedAt: string
  /** The user named it: the agent's titles no longer replace it. */
  renamed?: boolean
  /** How full its context window was last (agents report it only during a reply). */
  usage?: Usage
  /** The opening of its last reply (reply-preview.ts), if it had prose. */
  preview?: string
  /**
   * Its settings (model, effort, ...) as they were last: shown at once when it is opened, and
   * given to the agent again after it loads the session.
   */
  settings?: { options: ConfigOption[]; images: boolean }
  /** The git branch of its folder when its last turn ended; null outside a repository. */
  branch?: string | null
  /** Kiro's ids of its user messages, to fork it at one (see MessageId in acp-session.ts). */
  messageIds?: MessageId[]
  /** Roots of the repositories its agent changed files in (more may be under its folder). */
  repos?: string[]
  /** Its Bookmarks tab: files and folders (absolute paths) its agent or the user bookmarked. */
  bookmarks?: string[]
  /** Bookmarks the user removed: its agent's replies do not add them again (the user may). */
  unbookmarked?: string[]
  /** Bookmarks its agent added that the user has not seen in the Bookmarks tab yet (a dot on its icon). */
  newBookmarks?: string[]
  /** A turn ended while the user was in another session, and it has not been opened since. */
  unread?: boolean
  /** The user archived it (the sidebar's Archived group); its next turn's end takes it back out. */
  archived?: boolean
  /** Its last turn ended with an error (the sidebar marks it; the next turn that ends well clears it). */
  failed?: boolean
  /** The session whose agent started it (subsessions.ts), by the id the UI knows it by. */
  parent?: string
  /** A subsession: ISO 8601 time its parent started it. */
  started?: string
  /**
   * The id the UI knows the session by: the agent session id it was created with. It stays when
   * the session moves to another agent (and so gets another agent session id). Older entries
   * have none: their own agent session id is it (see uiId).
   */
  tangoId?: string
  /**
   * It moved from another agent: the first part of its conversation is in the transcript only, the
   * agent's own history starts at the switch.
   */
  switched?: boolean
  /**
   * The name of the agent that held the conversation before it moved: its new agent has not been
   * told the conversation yet (see handover.ts). Removed once it has.
   */
  handoverFrom?: string
  /**
   * It works in worktrees of its project's repositories (worktrees.ts): its agent gets their
   * folders instead of the repositories'. `cwd` stays the project's folder.
   */
  worktree?: Worktree
}

/** The id the UI knows a stored session by. */
export const uiId = (session: Pick<StoredSession, "sessionId" | "tangoId">) => session.tangoId ?? session.sessionId

const key = (connectorId: string, sessionId: string) => `${connectorId}\u0000${sessionId}`

function isStoredSession(value: unknown): value is StoredSession {
  const s = value as StoredSession | null
  return (
    typeof s?.connectorId === "string" &&
    typeof s.sessionId === "string" &&
    typeof s.cwd === "string" &&
    typeof s.createdIn === "string" &&
    (s.title === null || typeof s.title === "string") &&
    typeof s.updatedAt === "string"
  )
}

/**
 * The sessions started in Tango, in one JSON file shared by all connections of the server.
 * Writes are atomic and in order; the file is readable only by the user.
 */
export class SessionStore {
  private sessions: Promise<Map<string, StoredSession>> | undefined
  private writing = Promise.resolve()
  /** The file had something that could not be read. */
  private broken = false
  /** It could not be copied either: it is not written then. */
  private locked = false

  constructor(private readonly file: string = DEFAULT_SESSIONS_FILE) {}

  private load() {
    this.sessions ??= this.read()
    return this.sessions
  }

  private async read() {
    let list: StoredSession[] = []
    try {
      const { sessions } = JSON.parse(await readFile(this.file, "utf8")) as { sessions: unknown[] }
      list = sessions.filter(isStoredSession)
      this.broken = list.length < sessions.length
    } catch (error) {
      this.broken = (error as NodeJS.ErrnoException).code !== "ENOENT"
    }
    if (this.broken) {
      // The next change writes what could be read, so the file as it is stays beside it.
      const copy = `${this.file}.damaged-${Date.now()}`
      await copyFile(this.file, copy).then(
        () => console.error(`Could not read all sessions in ${this.file}. It is kept as ${copy}`),
        () => (this.locked = true)
      )
    }
    return new Map(list.map((s) => [key(s.connectorId, s.sessionId), s]))
  }

  /** Whether sessions are missing here because the file could not be read. */
  async damaged() {
    await this.load()
    return this.broken
  }

  /** All stored sessions, newest first. */
  async list(): Promise<StoredSession[]> {
    const sessions = [...(await this.load()).values()]
    return sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  async get(connectorId: string, sessionId: string): Promise<StoredSession | undefined> {
    return (await this.load()).get(key(connectorId, sessionId))
  }

  /** The stored session the UI knows by this id (see uiId). */
  async findByUiId(id: string): Promise<StoredSession | undefined> {
    return [...(await this.load()).values()].find((s) => uiId(s) === id)
  }

  /** Adds the session if it is not stored yet; returns true if it was added. */
  async add(session: StoredSession) {
    const sessions = await this.load()
    const k = key(session.connectorId, session.sessionId)
    if (sessions.has(k)) return false
    sessions.set(k, { ...session })
    await this.save(sessions)
    return true
  }

  /** Changes a stored session; returns false if it is not stored. */
  async update(
    connectorId: string,
    sessionId: string,
    changes: Partial<
      Pick<
        StoredSession,
        "cwd" | "title" | "updatedAt" | "renamed" | "usage" | "preview" | "settings" | "branch" | "messageIds" | "repos" | "bookmarks" | "unbookmarked" | "newBookmarks" | "unread" | "archived" | "failed" | "handoverFrom" | "worktree"
      >
    >
  ) {
    const sessions = await this.load()
    const stored = sessions.get(key(connectorId, sessionId))
    if (!stored) return false
    Object.assign(stored, changes)
    await this.save(sessions)
    return true
  }

  /**
   * Moves a stored session to another agent session (a switch of connector): it keeps its title,
   * preview, repositories and files, but not what belongs to the old agent (usage, message ids).
   * Returns false if it is not stored or the new one is.
   */
  async replace(
    connectorId: string,
    sessionId: string,
    next: Pick<StoredSession, "connectorId" | "sessionId" | "cwd" | "createdIn" | "createdWith" | "handoverFrom">
  ) {
    const sessions = await this.load()
    const stored = sessions.get(key(connectorId, sessionId))
    const target = key(next.connectorId, next.sessionId)
    if (!stored || sessions.has(target)) return false
    sessions.delete(key(connectorId, sessionId))
    const { usage: _usage, messageIds: _messageIds, createdWith: _createdWith, ...kept } = stored
    sessions.set(target, { ...kept, ...next, tangoId: uiId(stored), switched: true })
    await this.save(sessions)
    return true
  }

  /** Forgets a session; returns false if it is not stored. */
  async remove(connectorId: string, sessionId: string) {
    const sessions = await this.load()
    if (!sessions.delete(key(connectorId, sessionId))) return false
    await this.save(sessions)
    return true
  }

  private async save(sessions: Map<string, StoredSession>) {
    if (this.locked) throw new Error(`Could not read ${this.file}, so nothing is stored in it`)
    const write = async () => {
      await mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 })
      const temp = `${this.file}.${process.pid}.tmp`
      const text = JSON.stringify({ sessions: [...sessions.values()] }, null, 2) + "\n"
      await writeFile(temp, text, { mode: 0o600 })
      await rename(temp, this.file)
    }
    this.writing = this.writing.then(write, write)
    await this.writing
  }
}
