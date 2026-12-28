import { timingSafeEqual } from "node:crypto"
import { createReadStream } from "node:fs"
import { stat } from "node:fs/promises"
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http"
import type { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"
import { WebSocketServer } from "ws"
import { AgentProcesses } from "./acp-session.js"
import { Detached, handleAgentSocket } from "./agent-socket.js"
import { SessionStore } from "./session-store.js"
import { ChoiceCache, DEFAULT_AGENTS_FILE, DEFAULT_MODELS_FILE } from "./model-cache.js"
import { DEFAULT_OPTIONS_FILE, SessionOptionsStore } from "./session-options-store.js"
import { DEFAULT_SETTINGS_FILE, SettingsStore } from "./settings-store.js"
import { SubsessionHub } from "./subsessions.js"
import { DATA_DIR } from "./data-dir.js"
import { TranscriptStore } from "./transcript-store.js"
import { ProjectStore } from "./project-store.js"
import { allowedSomewhere, ProfileStore, rulesOf, type ProfileState } from "./profile-store.js"
import { removeOrphanWorktrees } from "./worktrees.js"
import { warmRepos } from "./warm-repos.js"
import { handleTerminalSocket } from "./terminal.js"
import { DEFAULT_CONNECTORS, type Connector } from "./connectors.js"
import { SKILLS_DIR, SkillStore } from "./skills.js"
import { DirectoryError, listDirectories, listFiles } from "./dirs.js"
import { sendImage } from "./images.js"
import { Work } from "./work.js"
import { DEFAULT_HISTORY_ROOTS, searchContent, type HistoryRoots } from "./search.js"

export { DEFAULT_CONNECTORS, type Connector } from "./connectors.js"
export { DATA_DIR, copyOldDataDir } from "./data-dir.js"
export { DEFAULT_TOKEN_FILE, generateToken, loadOrCreateToken } from "./token.js"

export interface ServerOptions {
  /**
   * Secret required on /api/* (as `Authorization: Bearer <token>`, except /api/health) and on
   * /ws (as `?token=<token>`, because browsers cannot set headers on WebSockets).
   */
  token: string
  /** Port to listen on. Use 0 for a random free port. */
  port?: number
  /** Interface to bind. Defaults to loopback so the server is not reachable from the network. */
  host?: string
  /** Directory with the built web UI (web/dist). When omitted, only /api and /ws are served. */
  staticDir?: string
  /** Agents the UI can talk to. Defaults to DEFAULT_CONNECTORS. */
  connectors?: Connector[]
  /** Working directory agents are started in. Defaults to $INIT_CWD, then process.cwd(). */
  cwd?: string
  /** Where the sessions started in Tango are kept. Defaults to ~/.tango/sessions.json. */
  sessionsFile?: string
  /** Where each agent's model list is kept. Defaults to ~/.tango/models.json. */
  modelsFile?: string
  /** Where each agent's global agent configs are kept. Defaults to ~/.tango/agents.json. */
  agentsFile?: string
  /** Where each agent's last settings are kept (default: ~/.tango/session-options.json). */
  optionsFile?: string
  /** Where agents are asked for their global agent configs. Defaults to the home folder. */
  homeDir?: string
  /** Where the app settings are kept. Defaults to ~/.tango/settings.json. */
  settingsFile?: string
  /** Where the profiles are kept. Defaults to profiles.json beside the settings file. */
  profilesFile?: string
  /** Where the sessions' transcripts are kept. Defaults to ~/.tango/transcripts. */
  transcriptsDir?: string
  /** Where the projects are kept, and where empty projects get their folder. Default ~/.tango. */
  projectsFile?: string
  projectsDir?: string
  /** Where the agents keep their session history, for searching it. Defaults to their own folders. */
  historyRoots?: Partial<HistoryRoots>
  /**
   * Start each connector's agent process when the server starts (with one session made and closed
   * again), so the first session does not wait for it. Off by default (tests).
   */
  warmAgents?: boolean
  /** How long a lost page\'s working sessions wait for it (default 30 s; tests use less). */
  reattachMs?: number
  /**
   * Look up the changes of every project's repositories when the server starts (warm-repos.ts), so
   * their counts show at once when a session is opened. Off by default (tests).
   */
  warmRepos?: boolean
  /**
   * Remove the worktrees no stored session uses when the server starts (worktrees.ts,
   * removeOrphanWorktrees). Off by default (tests).
   */
  cleanWorktrees?: boolean
}

/** The agents start at the latest this long after the server, also when git is slow. */
const WARM_AGENTS_AFTER_MS = 1500

/** Closing the server waits this long at most for what it still does. */
const CLOSE_WAIT_MS = 5000

export interface RunningServer {
  port: number
  url: string
  close(): Promise<void>
}

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
}

function sendJson(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" })
  res.end(JSON.stringify(body))
}

async function serveStatic(
  staticDir: string,
  req: IncomingMessage,
  res: ServerResponse
) {
  const { pathname } = new URL(req.url ?? "/", "http://localhost")
  const root = path.resolve(staticDir)
  const requested = path.resolve(root, "." + decodeURIComponent(pathname))

  // Block path traversal outside the static directory.
  if (requested !== root && !requested.startsWith(root + path.sep)) {
    sendJson(res, 403, { error: "Forbidden" })
    return
  }

  let file = requested
  const info = await stat(file).catch(() => undefined)
  if (!info?.isFile()) {
    // SPA fallback: unknown routes render index.html.
    file = path.join(root, "index.html")
  }

  const type = MIME_TYPES[path.extname(file)] ?? "application/octet-stream"
  res.writeHead(200, { "Content-Type": type })
  createReadStream(file)
    .on("error", () => res.destroy())
    .pipe(res)
}

const MAX_REQUEST_BYTES = 200_000

async function handleSubsession(hub: SubsessionHub, req: IncomingMessage, res: ServerResponse) {
  // Browsers send an Origin with a POST: only the command may call this.
  if (req.headers.origin !== undefined) return sendJson(res, 403, { error: "Forbidden" })
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > MAX_REQUEST_BYTES) return sendJson(res, 413, { error: "Too long" })
    chunks.push(chunk as Buffer)
  }
  let body: Record<string, unknown>
  try {
    body = JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown>
  } catch {
    return sendJson(res, 400, { error: "Invalid JSON" })
  }
  const { key, action, target, text, model, effort } = body ?? {}
  const owner = hub.ownerOf(String(key))
  if (!owner) return sendJson(res, 401, { error: "Unknown session key. Use the one from the latest note." })
  if ((action !== "spawn" && action !== "send") || typeof target !== "string" || typeof text !== "string" || !text.trim()) {
    return sendJson(res, 400, { error: "Bad request" })
  }
  try {
    const message = await owner.run({
      action,
      target,
      text,
      ...(typeof model === "string" ? { model } : {}),
      ...(typeof effort === "string" ? { effort } : {}),
    })
    sendJson(res, 200, { message })
  } catch (error) {
    sendJson(res, 400, { error: error instanceof Error ? error.message : String(error) })
  }
}

/** Only accept WebSocket connections from pages served on localhost. */
function isLocalOrigin(origin: string | undefined) {
  if (!origin) return true // non-browser clients (CLI tools) send no Origin
  try {
    const { hostname } = new URL(origin)
    return ["localhost", "127.0.0.1", "[::1]"].includes(hostname)
  } catch {
    return false
  }
}

/** Constant-time comparison, so the token cannot be guessed from response timing. */
function tokenMatches(expected: Buffer, given: string | null | undefined) {
  if (!given) return false
  const actual = Buffer.from(given)
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}

function bearerToken(req: IncomingMessage) {
  const header = req.headers.authorization
  return header?.startsWith("Bearer ") ? header.slice("Bearer ".length) : undefined
}

export async function startServer(
  options: ServerOptions
): Promise<RunningServer> {
  const {
    port = 3001,
    host = "127.0.0.1",
    staticDir,
    token,
    connectors = DEFAULT_CONNECTORS,
    // INIT_CWD is where `npm run ...` was started (the repo root in dev).
    cwd = process.env.INIT_CWD ?? process.cwd(),
  } = options
  if (!token) throw new Error("startServer: a token is required")
  const expectedToken = Buffer.from(token)
  const historyRoots: HistoryRoots = { ...DEFAULT_HISTORY_ROOTS, ...options.historyRoots }

  const hub = new SubsessionHub(path.join(path.dirname(options.sessionsFile ?? path.join(DATA_DIR, "sessions.json")), "subsessions"))

  const server = createServer((req, res) => {
    const { pathname } = new URL(req.url ?? "/", "http://localhost")

    // Public, so readiness checks (scripts/app.mjs) work without the token. Reveals nothing.
    if (pathname === "/api/health") {
      sendJson(res, 200, { status: "ok" })
      return
    }
    // The `tango` command of an agent: its session's key is what allows it, not the token.
    if (pathname === "/api/subsessions" && req.method === "POST") {
      handleSubsession(hub, req, res).catch(() => sendJson(res, 500, { error: "Internal error" }))
      return
    }
    if (pathname.startsWith("/api/")) {
      if (!tokenMatches(expectedToken, bearerToken(req))) {
        sendJson(res, 401, { error: "Unauthorized" })
        return
      }
      if (pathname === "/api/dirs" && req.method === "GET") {
        const requested = new URL(req.url ?? "/", "http://localhost").searchParams.get("path")
        listDirectories(requested ?? cwd).then(
          (listing) => sendJson(res, 200, listing),
          (error: unknown) =>
            error instanceof DirectoryError
              ? sendJson(res, 400, { error: error.message })
              : sendJson(res, 500, { error: "Internal error" })
        )
        return
      }
      if (pathname === "/api/files" && req.method === "GET") {
        const requested = new URL(req.url ?? "/", "http://localhost").searchParams.get("path")
        listFiles(requested ?? cwd).then(
          (files) => sendJson(res, 200, { files }),
          (error: unknown) =>
            error instanceof DirectoryError
              ? sendJson(res, 400, { error: error.message })
              : sendJson(res, 500, { error: "Internal error" })
        )
        return
      }
      // The messages of the stored sessions that contain `q` (read from the agents' history).
      if (pathname === "/api/search" && req.method === "GET") {
        const q = new URL(req.url ?? "/", "http://localhost").searchParams.get("q") ?? ""
        sessionStore
          .list()
          .then((sessions) => searchContent(sessions, q, historyRoots))
          .then(
            (hits) => sendJson(res, 200, { hits }),
            () => sendJson(res, 500, { error: "Internal error" })
          )
        return
      }
      // An image file an agent reply names: `path` absolute, "~/..." or relative to `base`.
      if (pathname === "/api/image" && req.method === "GET") {
        const params = new URL(req.url ?? "/", "http://localhost").searchParams
        sendImage(res, params.get("path") ?? "", params.get("base")).catch(() =>
          sendJson(res, 500, { error: "Internal error" })
        )
        return
      }
      sendJson(res, 404, { error: "Not found" })
      return
    }
    if (staticDir && (req.method === "GET" || req.method === "HEAD")) {
      serveStatic(staticDir, req, res).catch(() =>
        sendJson(res, 500, { error: "Internal error" })
      )
      return
    }
    sendJson(res, 404, { error: "Not found" })
  })

  // Two WebSocket endpoints on the one server: /ws (the agents) and /term (a shell). Both need a
  // local origin and the token, checked before the upgrade.
  const allowed = (req: IncomingMessage) =>
    isLocalOrigin(req.headers.origin) &&
    tokenMatches(expectedToken, new URL(req.url ?? "/", "http://localhost").searchParams.get("token"))
  const wss = new WebSocketServer({ noServer: true })
  const termWss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 })
  server.on("upgrade", (req, socket, head) => {
    const { pathname } = new URL(req.url ?? "/", "http://localhost")
    const target = pathname === "/ws" ? wss : pathname === "/term" ? termWss : null
    if (!target) {
      socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n")
      socket.destroy()
      return
    }
    if (!allowed(req)) {
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n")
      socket.destroy()
      return
    }
    target.handleUpgrade(req, socket, head, (client) => target.emit("connection", client, req))
  })

  const sessionStore = new SessionStore(options.sessionsFile)
  const modelCache = new ChoiceCache(options.modelsFile ?? DEFAULT_MODELS_FILE)
  const agentCache = new ChoiceCache(options.agentsFile ?? DEFAULT_AGENTS_FILE)
  const optionsStore = new SessionOptionsStore(options.optionsFile ?? DEFAULT_OPTIONS_FILE)
  const settingsStore = new SettingsStore(options.settingsFile)
  const profileStore = new ProfileStore(
    connectors,
    settingsStore,
    options.profilesFile ?? path.join(path.dirname(options.settingsFile ?? DEFAULT_SETTINGS_FILE), "profiles.json")
  )
  const transcriptStore = new TranscriptStore(options.transcriptsDir)
  const projectStore = new ProjectStore(options.projectsFile, options.projectsDir, () =>
    // Profiles that cannot be read allow nothing: then no list is lost either.
    profileStore.get().then(({ profiles }) => profiles.some((p) => p.connectors.length < connectors.length), () => true)
  )
  // One process per connector for all connections' sessions (where the agent can share one).
  const processes = new AgentProcesses()
  const work = new Work()
  const skillStore = new SkillStore(
    async () => {
      const folder = (await settingsStore.get()).projectsFolder
      const home = options.homeDir ?? os.homedir()
      const parent =
        folder === undefined ? projectStore.folder : folder === "~" || folder.startsWith("~/") ? path.join(home, folder.slice(1)) : folder
      return path.join(parent, SKILLS_DIR)
    },
    connectors,
    options.homeDir
  )
  /** The profiles as last known here. */
  let profiles: ProfileState | null = null
  // Before any connection's listener: they wait for the restart started here.
  skillStore.subscribe((changed) => {
    for (const connector of connectors) {
      if (!connector.skills?.restartOnChange || !changed.includes(connector.id)) continue
      // One that no profile allows any more only loses its old process.
      const start = profiles === null || allowedSomewhere(profiles, connector.id)
      void processes.restart(connector, options.homeDir ?? os.homedir(), start).catch((error) =>
        console.error(`Could not start ${connector.name} again:`, error instanceof Error ? error.message : error)
      )
    }
  })
  const writeSubsessionFiles = async (state: ProfileState) => {
    profiles = state
    const written = hub.write(connectors, async () => {
      const offered = await modelCache.all()
      return state.profiles.map((p) => ({ ...p, rules: rulesOf(state, p, offered) }))
    })
    // Tracked, since a list of models may still change while the server closes.
    work.track(written, "Could not write the subsession files")
    await written.catch(() => {})
  }
  // A model may be offered no more, or again.
  modelCache.subscribe(() => void (profiles && writeSubsessionFiles(profiles)))
  profileStore.subscribe((state) => {
    void writeSubsessionFiles(state)
    for (const connector of connectors) if (!allowedSomewhere(state, connector.id)) processes.stop(connector.id)
  })
  await profileStore.init()
  await projectStore.init()
  await profileStore.get().then(writeSubsessionFiles, (error: unknown) => console.error(error instanceof Error ? error.message : error))
  // Pages that lost their connection while a session worked.
  const detached = new Detached(options.reattachMs)
  wss.on("connection", (socket, req: IncomingMessage) => {
    const client = new URL(req.url ?? "/", "http://localhost").searchParams.get("client")
    const create = () =>
      handleAgentSocket(socket, {
        ...(client ? { reattach: { detached, client } } : {}),
        connectors,
        cwd,
        sessionStore,
        modelCache,
        agentCache,
        optionsStore,
        settingsStore,
        transcriptStore,
        projectStore,
        profileStore,
        processes,
        work,
        skillStore,
        subsessions: hub,
        ...(options.homeDir ? { homeDir: options.homeDir } : {}),
      })
    if (client) detached.join(client, socket, create)
    else create()
  })
  termWss.on("connection", (socket) => {
    handleTerminalSocket(socket, { cwd })
  })

  let closed = false
  // The repositories of "Your turn" first, for they take half a second when nothing else runs, and
  // several while the agents start. Before the server listens: the UI asks git too once it is up.
  const turnDone = new Promise<void>((resolve) => {
    if (!options.warmRepos) return resolve()
    setTimeout(resolve, WARM_AGENTS_AFTER_MS).unref()
    void warmRepos(sessionStore, projectStore, () => closed, { turnDone: resolve }).catch((error) => {
      console.error("Could not look up the repositories ahead:", error)
      resolve()
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once("error", (error) => {
      closed = true
      reject(error)
    })
    server.listen(port, host, () => resolve())
  })

  const actualPort = (server.address() as AddressInfo).port
  hub.port = actualPort
  // Only once listening: a server that could not take its port starts no agents.
  if (options.warmAgents) {
    void turnDone.then(async () => {
      const state = await profileStore.get()
      if (closed) return
      const home = options.homeDir ?? os.homedir()
      for (const connector of connectors.filter((c) => allowedSomewhere(state, c.id))) {
        void processes.warm(connector, home).catch((error) =>
          console.error(`Could not start ${connector.name} ahead:`, error instanceof Error ? error.message : error)
        )
      }
    }).catch((error) => console.error("Could not start the agents ahead:", error))
  }
  // Worktrees left by a crash, or by a server that stopped before it removed them.
  if (options.cleanWorktrees) {
    void (async () => {
      // Which ones are used is not known then.
      if (await sessionStore.damaged()) return
      const used = new Set((await sessionStore.list()).flatMap((s) => (s.worktree ? [s.worktree.id] : [])))
      const folder = (await settingsStore.get()).projectsFolder
      const home = options.homeDir ?? os.homedir()
      const parent =
        folder === undefined ? projectStore.folder : folder === "~" || folder.startsWith("~/") ? path.join(home, folder.slice(1)) : folder
      const removed = await removeOrphanWorktrees(parent, used)
      if (removed.length > 0) console.log(`Removed ${removed.length} unused worktree(s): ${removed.join(", ")}`)
    })().catch((error) => console.error("Could not clean up the worktrees:", error))
  }

  return {
    port: actualPort,
    url: `http://${host}:${actualPort}`,
    close: () =>
      new Promise((resolve) => {
        closed = true
        detached.stop()
        // Heard by the connections first: they end what they run.
        const gone = [...wss.clients].map((client) => new Promise((ended) => client.once("close", ended)))
        for (const client of [...wss.clients, ...termWss.clients]) client.terminate()
        work.track(Promise.all(gone), "Could not close a connection")
        work.track(processes.closeAll(), "Could not stop the agents")
        wss.close()
        termWss.close()
        // What they still write is written before the server counts as closed.
        server.close(() => void work.done(CLOSE_WAIT_MS).then(resolve))
      }),
  }
}
