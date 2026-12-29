// Profiles per project end to end: what each profile allows is enforced by the server.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { describe, test } from "node:test"
import WebSocket from "ws"
import { startServer } from "../dist/index.js"

const TOKEN = "test-token-0123456789"
const fakeAgent = path.join(import.meta.dirname, "fake-agent.mjs")
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** The tasks of the tests. */
const TASKS = [{ id: "find", name: "find it" }, { id: "fix", name: "fix it", instructions: "Test it" }]
/** Models of these connectors: the first one's for new sessions and "find it", the last one's for "fix it". */
const models = (first, last = first) => ({ standard: { connectorId: first }, tasks: picks({ find: { connectorId: first }, fix: { connectorId: last } }) })
/** TASKS with these models by id. */
const picks = (by) => TASKS.map((task) => ({ ...task, pick: by[task.id] }))
/** Which connectors are on. */
const on = (...ids) => ({ claude: ids.includes("claude"), kiro: ids.includes("kiro") })
/** A profile with these connectors on. */
const profile = (id, connectors, more = {}) => ({
  id, name: id[0].toUpperCase() + id.slice(1), color: "blue", connectors: on(...connectors), subsessions: true,
  autoApprove: { kinds: [], mcp: {} }, favouriteModels: {}, favouriteAgents: {}, ...models(...connectors), ...more,
})
const WORK = profile("work", ["kiro"])
/** Like WORK, but its default model is Claude, which is off: a blocked session has nowhere to go by itself. */
const STUCK = profile("work", ["kiro"], { standard: { connectorId: "claude" } })
const HOME = profile("home", ["claude"], {
  tasks: picks({ find: { connectorId: "claude", model: "small" }, fix: { connectorId: "claude", model: "big", effort: "high" } }),
})
/** profiles.json: these profiles, and other values beside them. */
const file = (at, profiles, projects = {}, shared = {}) =>
  JSON.stringify({
    profiles,
    projects: Object.fromEntries(Object.entries(projects).map(([name, id]) => [at(name), id])),
    ...shared,
  })
/** profiles.json in the shape from before every profile had its own tasks, switch, rules and stars. */
const oldFile = (at, profiles, projects = {}, shared = {}) =>
  JSON.stringify({
    tasks: TASKS, subsessions: true, autoApprove: { kinds: [], mcp: {} },
    profiles: profiles.map(({ subsessions, autoApprove, favouriteModels, favouriteAgents, tasks, ...p }) => ({
      ...p, tasks: Object.fromEntries(tasks.filter((task) => task.pick).map((task) => [task.id, task.pick])),
    })),
    projects: Object.fromEntries(Object.entries(projects).map(([name, id]) => [at(name), id])),
    ...shared,
  })
/** Leaves only this connector on in a profile. */
const use = (id, connectorId) => ({ type: "update_profile", id, changes: { connectors: on(connectorId) }, confirmed: true })

/** A server with two connectors and the project folders "one" and "two"; `state` is the profiles in profiles.json (none: a first start). */
async function setup(t, { state, shared, settings, projects = {}, warmAgents = false, claude = ["--close"], kiro = ["--close"], prepare } = {}) {
  const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), "tango-profiles-")))
  const at = (name) => path.join(dir, name)
  await mkdir(at("one"))
  await mkdir(at("two"))
  await mkdir(at("home"))
  if (settings) await writeFile(at("settings.json"), JSON.stringify(settings))
  if (state) {
    await writeFile(at("profiles.json"), typeof state === "string" ? state : file(at, state, projects, shared))
  }
  await writeFile(
    at("projects.json"),
    JSON.stringify({ projects: ["one", "two"].map((name) => ({ id: name, name, root: at(name), folders: [], createdAt: "2026-01-01" })) })
  )
  if (prepare) await prepare(at)
  const connector = (id, name) => ({
    id, name, command: process.execPath,
    args: [fakeAgent, "--v3", ...(id === "claude" ? claude : kiro), "--fork=cursors", `--store=${at(`${id}.json`)}`, `--log=${at(`${id}.log`)}`],
  })
  const options = {
    port: 0, token: TOKEN, cwd: at("one"), homeDir: at("home"), warmAgents,
    connectors: [connector("claude", "Claude"), connector("kiro", "Kiro")],
    sessionsFile: at("sessions.json"), modelsFile: at("models.json"), agentsFile: at("agents.json"), optionsFile: at("options.json"),
    settingsFile: at("settings.json"), transcriptsDir: at("transcripts"), projectsFile: at("projects.json"), projectsDir: at("projects"),
  }
  const servers = [await startServer(options)]
  const pages = []
  t.after(async () => {
    for (const page of pages) page.socket.close()
    await servers.at(-1).close()
    await rm(dir, { recursive: true })
  })
  const open = async (client) => {
    const socket = new WebSocket(`${servers.at(-1).url.replace("http", "ws")}/ws?token=${TOKEN}${client ? `&client=${client}` : ""}`, { origin: "http://localhost:5173" })
    let messages = []
    const waiters = new Set()
    socket.on("message", (data) => {
      messages.push(JSON.parse(data.toString()))
      for (const check of [...waiters]) check()
    })
    await new Promise((resolve, reject) => (socket.once("open", resolve), socket.once("error", reject)))
    const until = (pred, ms = 6000) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`timeout ${pred}: ${JSON.stringify(messages.map((m) => (m.type === "sessions" || m.type === "hello" ? m.type : m)))}`)), ms)
        const check = () => {
          const found = messages.find(pred)
          if (found) (clearTimeout(timer), waiters.delete(check), resolve(found))
        }
        waiters.add(check)
        check()
      })
    const send = (message) => socket.send(JSON.stringify(message))
    const text = () => messages.filter((m) => m.type === "agent_text").map((m) => m.text).join("")
    const page = {
      socket, until, send, text,
      messages: () => messages,
      clear: () => (messages = []),
      prompt: (connectorId, words) => send({ type: "prompt", connectorId, text: words }),
      said: (pattern) => until(() => pattern.test(text())),
      error: (pattern) => until((m) => m.type === "error" && pattern.test(m.message)),
      /** Sends a profile change and waits for its answer: "saved", why it was refused, or the question. */
      change: async (message) => {
        messages = messages.filter((m) => m.type !== "profiles" && m.type !== "profile_saved")
        send(message)
        const { error, question } = await until((m) => m.type === "profile_saved")
        return error ?? question ?? "saved"
      },
      /** Opens a project's folder with a session of this connector and one prompt; its id. */
      work: async (name, connectorId, words) => {
        if (name !== "one") {
          send({ type: "set_cwd", path: at(name) })
          await until((m) => m.type === "cwd" && m.path === at(name))
        }
        send({ type: "start", connectorId })
        const { sessionId } = await until((m) => m.type === "session" && m.connectorId === connectorId)
        send({ type: "prompt", connectorId, text: words })
        return sessionId
      },
    }
    pages.push(page)
    await until((m) => m.type === "hello")
    return page
  }
  /** Everything the connector's agents received, and the starts of their processes, after the first `from` entries. */
  const got = async (id, from = 0) =>
    existsSync(at(`${id}.log`)) ? (await readFile(at(`${id}.log`), "utf8")).split("\n").slice(0, -1).slice(from).map((l) => JSON.parse(l)) : []
  /** What of it gives them something, or takes it away: "session/new one", "session/prompt hi", ... */
  const heard = async (id, from = 0) =>
    (await got(id, from)).flatMap(({ method, cwd, params }) => {
      if (["initialize", "quota/status"].includes(method)) return []
      const where = cwd ?? params.cwd
      const what = method === "session/prompt" ? userText(params.prompt) : where && path.basename(where)
      return [what ? `${method} ${what}` : method]
    })
  /** The settings its agents were given: "model small", ... */
  const given = async (id, from = 0) =>
    (await got(id, from)).filter((m) => m.method === "session/set_config_option").map(({ params }) => `${params.configId} ${params.value}`)
  /** The instructions for subsessions of a profile, once they match. */
  const doc = async (id, pattern = /./) => {
    for (let i = 0; ; i++) {
      const text = await readFile(path.join(at("subsessions"), `subsessions-${id}.md`), "utf8").catch(() => "")
      if (pattern.test(text)) return text
      assert.ok(i < 100, `${pattern} in ${text}`)
      await wait(20)
    }
  }
  const mark = async (id) => (await got(id)).length
  /** Waits until the connector's agents received a message. */
  const until = async (id, method, from = 0) => {
    for (let i = 0; i < 300; i++) {
      const found = (await got(id, from)).find((m) => m.method === method)
      if (found) return found
      await wait(20)
    }
    throw new Error(`${id} never received ${method}: ${await heard(id, from)}`)
  }
  const starts = async (id) => (await got(id)).filter((m) => m.method === "start").length
  /** Changes profiles.json as another server would: this one is not told. */
  const put = (profiles, chosen) => writeFile(at("profiles.json"), file(at, profiles, chosen))
  const restart = async () => {
    await servers.at(-1).close()
    servers.push(await startServer(options))
  }
  return { dir, at, open, url: () => servers.at(-1).url, starts, restart, got, heard, given, doc, mark, until, put, stored: async () => JSON.parse(await readFile(at("profiles.json"), "utf8")) }
}

/** The prompt without the notes Tango puts around it. */
const userText = (prompt) =>
  prompt.map((p) => p.text ?? "").join("").replace(/<tango-context>Subsession report/g, "REPORT").replace(/<tango-context>[\s\S]*?<\/tango-context>/g, "").replace(/<\/tango-context>/g, "").trim().split("\n")[0].slice(0, 60)

const BOTH = profile("both", ["claude", "kiro"])
/** The other projects' folders as projects.json has them. */
const link = (at, folders) =>
  writeFile(at("projects.json"), JSON.stringify({ projects: ["one", "two"].map((name) => ({ id: name, name, root: at(name), folders: folders[name] ?? [], createdAt: "2026-01-01" })) }))

const assign = (id, name, at) => ({ type: "set_project_profile", root: at(name), id })

describe("profiles", { concurrency: 4 }, () => {
  test("the first start makes Default from the user's settings", async (t) => {
    const autoApprove = { kinds: ["read"], mcp: { claude: ["jira"] } }
    const rule = (task, model, effort, more = {}) => ({ task, connectorId: "claude", model, effort, ...more })
    const rules = [
      rule("search", "haiku", "low"), rule("tests", "haiku", "low", { instructions: "Be short" }), rule("logs", "haiku", "low"),
      rule("changes", "sonnet", "medium"), rule("design", "opus", "medium"),
      rule("bugs", "opus", "high"), rule("speed", "opus", "high"), rule("review", "opus", "high"),
    ]
    const s = await setup(t, { settings: { autoApprove, subsessions: false, subsessionRules: rules, lastConnector: "kiro", favouriteModels: { kiro: ["m"] } } })
    const { profiles, ...shared } = await s.stored()
    assert.deepEqual(shared, { projects: {} })
    assert.equal(profiles.length, 1)
    const { id, color, tasks, ...first } = profiles[0]
    assert.ok(id && color)
    assert.deepEqual(first, {
      name: "Default", connectors: on("claude", "kiro"), standard: { connectorId: "kiro" },
      subsessions: false, autoApprove, favouriteModels: { kiro: ["m"] }, favouriteAgents: {},
    })
    assert.deepEqual(
      tasks.map((task) => [task.name, task.instructions, task.pick]),
      rules.map(({ task, instructions, ...pick }) => [task, instructions, pick])
    )
    // Only the first start does: a later one keeps the profiles.
    const c = await s.open()
    await c.change({ type: "update_profile", id, changes: { name: "Mine" } })
    await s.restart()
    assert.equal((await s.stored()).profiles[0].name, "Mine")
  })

  test("the first start gives a task of a connector that is gone, or a rule without a model, no model of its own", async (t) => {
    const read = async (settings) => {
      const { profiles } = await (await setup(t, { settings })).stored()
      return { standard: profiles[0].standard, tasks: profiles[0].tasks.map((task) => [task.name, task.pick ?? null]) }
    }
    assert.deepEqual(await read({}), { standard: { connectorId: "claude" }, tasks: [] })
    const few = await read({ lastConnector: "gone", subsessionRules: [{ task: "a", connectorId: "kiro" }, { task: "b", connectorId: "gone", model: "x" }] })
    assert.deepEqual(few, { standard: { connectorId: "claude" }, tasks: [["a", { connectorId: "kiro" }], ["b", null]] })
  })

  test("the first profile is that of every project without a chosen one, and is not deleted", async (t) => {
    const s = await setup(t, { state: [HOME] })
    let c = await s.open()
    assert.match(await c.change({ type: "remove_profile", id: "home" }), /Home stays/)
    // Also when it is the only one, it blocks what is off.
    c.prompt("kiro", "secret")
    await c.error(/The profile Home does not allow Kiro/)
    c.prompt("claude", "hi")
    await c.said(/echo: hi/)
    await c.until((m) => m.type === "turn_end")
    c.send({ type: "create_project", name: "new" })
    await c.until((m) => m.type === "projects" && m.projects.some((p) => p.name === "new"))
    // With a second one nothing changes for them.
    assert.equal(await c.change({ type: "add_profile", id: "work", name: "Work" }), "saved")
    c.clear()
    c.prompt("claude", "again")
    await c.said(/echo: again/)
    await c.until((m) => m.type === "turn_end")
    c.clear()
    c.send({ type: "new_session", connectorId: "kiro" })
    await c.error(/The profile Home does not allow Kiro/)
    assert.deepEqual(await s.heard("kiro"), [])
    // It can be renamed, and is still theirs after a restart; one that no project has is deleted.
    assert.equal(await c.change({ type: "update_profile", id: "home", changes: { name: "Mine" } }), "saved")
    assert.match(await c.change({ type: "remove_profile", id: "home" }), /Mine stays/)
    assert.equal(await c.change({ type: "remove_profile", id: "work" }), "saved")
    await s.restart()
    c = await s.open()
    c.prompt("kiro", "secret")
    await c.error(/The profile Mine does not allow Kiro/)
    assert.deepEqual((await s.stored()).projects, {})
  })

  test("a new profile has every connector on, the model for new sessions of the first one, and no tasks, rules or stars", async (t) => {
    const s = await setup(t, { state: [HOME], projects: { two: "home" } })
    const c = await s.open()
    assert.equal(await c.change({ type: "add_profile", id: "work", name: "Work" }), "saved")
    const [first, work] = (await s.stored()).profiles
    assert.deepEqual(work.connectors, on("claude", "kiro"))
    assert.deepEqual(
      [work.standard, work.tasks, work.subsessions, work.autoApprove, work.favouriteModels, work.favouriteAgents],
      [first.standard, [], false, { kinds: [], mcp: {} }, {}, {}]
    )
    // Projects can have it at once, with what is off in the first one.
    assert.equal(await c.change(assign("work", "one", s.at)), "saved")
    await c.work("one", "kiro", "hi")
    await c.said(/echo: hi/)
    // Its models are its own.
    await c.change({ type: "add_task", profileId: "work", id: "find" })
    await c.change({ type: "update_task", profileId: "work", id: "find", changes: { pick: { connectorId: "kiro" } } })
    assert.deepEqual((await s.stored()).profiles[0].tasks, HOME.tasks)
    assert.match(await c.change({ type: "set_project_profile", root: "/not/a/project", id: "work" }), /Unknown project/)
  })

  test("with several profiles a new project needs a choice", async (t) => {
    const s = await setup(t, { state: [WORK, HOME] })
    const c = await s.open()
    c.send({ type: "create_project", name: "new" })
    await c.error(/Choose a profile/)
    c.send({ type: "create_project", name: "new", profileId: "gone" })
    await c.error(/no longer exists/)
    assert.ok(!existsSync(path.join(s.at("projects"), "_projects", "new")), "nothing is made for it")
    c.send({ type: "create_project", name: "new", profileId: "home" })
    const { projects } = await c.until((m) => m.type === "projects" && m.projects.some((p) => p.name === "new"))
    assert.equal((await s.stored()).projects[projects.find((p) => p.name === "new").root], "home")
  })

  test("a connector that a later Tango added is off where the user turned one off", async (t) => {
    // Kiro is not in the file yet.
    const s = await setup(t, {
      state: [{ ...profile("home", ["claude"]), connectors: { claude: true } }, { ...profile("work", ["claude"]), connectors: { claude: true, gone: false } }],
      projects: { two: "work" },
    })
    const c = await s.open()
    assert.deepEqual(c.messages()[0].profiles.profiles.map((p) => p.connectors), [["claude", "kiro"], ["claude"]])
    assert.equal(await attempt(s, "one", "kiro"), null)
    assert.match(await attempt(s, "two", "kiro"), /The profile Work does not allow Kiro/)
    // A change stores what it was until then.
    await c.change({ type: "update_profile", id: "work", changes: { name: "Job" } })
    assert.deepEqual((await s.stored()).profiles[1].connectors, { claude: true, gone: false, kiro: false })
    await c.change({ type: "update_profile", id: "work", changes: { connectors: { kiro: true } } })
    assert.equal(await attempt(s, "two", "kiro"), null)
  })

  test("turning a connector off moves the model for new sessions and clears its task models, in one change", async (t) => {
    const s = await setup(t, {
      state: [HOME, profile("both", ["claude"], {
        connectors: on("claude", "kiro"), tasks: picks({ find: { connectorId: "claude", model: "small" }, fix: { connectorId: "kiro", model: "big", effort: "high" } }),
      })],
      projects: { one: "both" },
    })
    const c = await s.open()
    const both = async () => (await s.stored()).profiles[1]
    const change = (changes) => c.change({ type: "update_profile", id: "both", changes })
    c.clear()
    assert.equal(await change({ connectors: { claude: false } }), "saved")
    await wait(100)
    assert.deepEqual(c.messages().filter((m) => m.type === "profiles").length, 1)
    const kiro = { connectorId: "kiro" }
    const after = { ...(await both()) }
    assert.deepEqual([after.connectors, after.standard, after.tasks], [on("kiro"), kiro, [TASKS[0], { ...TASKS[1], pick: { connectorId: "kiro", model: "big", effort: "high" } }]])
    // The other profile keeps its own.
    assert.deepEqual((await s.stored()).profiles[0], HOME)
    // Refused: the last one that is on, and a model of one that is off or unknown. Nothing changes.
    assert.match(await change({ connectors: { kiro: false } }), /Both needs a connector that is on/)
    assert.match(await change({ standard: { connectorId: "claude" } }), /is off in Both/)
    const task = (changes) => c.change({ type: "update_task", profileId: "both", id: "find", changes })
    assert.match(await task({ pick: { connectorId: "claude", model: "small" } }), /is off in Both/)
    for (const standard of [{ connectorId: "unknown" }, { model: "big" }, null, "kiro"]) assert.match(await change({ standard }), /Expected a model/)
    for (const connectors of [{ unknown: true }, { claude: "yes" }, {}, null]) assert.match(await change({ connectors }), /Expected connectors/)
    assert.match(await c.change({ type: "update_task", profileId: "both", id: "nothing", changes: {} }), /task no longer exists/)
    assert.deepEqual(await both(), after)
    // A new session has the connector that is left, also when the page names the other one.
    c.send({ type: "start" })
    await c.until((m) => m.type === "session" && m.connectorId === "kiro")
    assert.match(await attempt(s, "one", "claude"), /The profile Both does not allow Claude/)
    assert.deepEqual(await s.heard("claude"), [])
    // On again: its models stay as they are until they are picked. Models alone turn nothing on or off.
    assert.equal(await change({ connectors: { claude: true } }), "saved")
    assert.deepEqual((await both()).standard, kiro)
    assert.equal(await task({ pick: kiro }), "saved")
    assert.deepEqual((await both()).connectors, on("claude", "kiro"))
    assert.equal(await attempt(s, "one", "claude"), null)
  })

  test("a profile that a project has is not deleted", async (t) => {
    const s = await setup(t, { state: [HOME, WORK], projects: { one: "work" } })
    const c = await s.open()
    const other = await s.open()
    assert.match(await c.change({ type: "remove_profile", id: "work" }), /Projects use/)
    c.send({ type: "delete_project", id: "one" })
    await c.until((m) => m.type === "projects" && !m.projects.some((p) => p.id === "one"))
    other.clear()
    assert.equal(await c.change({ type: "remove_profile", id: "work" }), "saved")
    // Every window is told.
    assert.deepEqual((await other.until((m) => m.type === "profiles")).profiles.map((p) => p.id), ["home"])
  })

  test("a connector that is not allowed is refused and never starts", async (t) => {
    const s = await setup(t, { state: [WORK, HOME], projects: { one: "work" } })
    const c = await s.open()
    for (const message of [
      { type: "start", connectorId: "claude" },
      { type: "new_session", connectorId: "claude" },
      { type: "prompt", connectorId: "claude", text: "hi" },
    ]) {
      c.clear()
      c.send(message)
      await c.error(/The profile Work does not allow Claude/)
    }
    await c.work("one", "kiro", "hello")
    await c.until((m) => m.type === "turn_end")
    const from = await s.mark("kiro")
    c.clear()
    c.send({ type: "switch_connector", connectorId: "claude" })
    await c.error(/does not allow Claude/)
    await wait(100)
    for (const message of [{ type: "start", connectorId: "claude" }, { type: "prompt", connectorId: "claude", text: "secret" }]) {
      c.clear()
      c.send(message)
      await c.error(/does not allow Claude/)
      await wait(100)
    }
    assert.deepEqual(await s.heard("kiro", from), [])
    // Refused before anything changed: the conversation goes on.
    c.prompt("kiro", "still here")
    await c.said(/echo: still here/)
    c.prompt("kiro", "tango spawn claude 'x'")
    await c.said(/failed: The profile Work does not allow Claude/)
    c.prompt("kiro", "tango spawn nobody 'x'")
    await c.said(/Use one of: kiro(?!,)/)
    assert.equal(await s.starts("claude"), 0)
  })

  test("a blocked session on screen goes on with the default model of its profile, and the handover comes with the first prompt", async (t) => {
    const WORK_BIG = profile("work", ["kiro"], { standard: { connectorId: "kiro", model: "small" } })
    const s = await setup(t, { state: [WORK_BIG, HOME], projects: { one: "home" } })
    const c = await s.open()
    const id = await c.work("one", "claude", "before the block")
    await c.until((m) => m.type === "turn_end")
    await wait(100)
    c.clear()
    await c.change(assign("work", "one", s.at))
    const note = await c.until((m) => m.type === "session_continued")
    const from = await s.mark("claude")
    assert.equal(note.message, "Claude is off in Work. Continues with Kiro, SMALL.")
    const changed = await c.until((m) => m.type === "connector_changed")
    assert.deepEqual([changed.connectorId, changed.sessionId], ["kiro", id])
    const shown = await c.until((m) => m.type === "session" && m.connectorId === "kiro")
    assert.equal(shown.options.find((o) => o.category === "model").currentId, "small")
    // Nothing is sent to the new agent before a prompt, and nothing to the blocked one.
    assert.deepEqual((await s.heard("kiro")).filter((x) => x.startsWith("session/prompt")), [])
    c.clear()
    c.prompt("kiro", "after the block")
    await c.until((m) => m.type === "turn_end")
    assert.match(c.text(), /This conversation was held with Claude until now\. You are Kiro/)
    assert.ok(c.text().includes("User: before the block"))
    assert.deepEqual(await s.heard("claude", from), [])
  })

  test("a blocked session whose default does not run stays blocked and goes on with another connector that its profile allows", async (t) => {
    // Its default is Claude, which is off: the automatic switch has nowhere to go and the session stays blocked.
    const FALLBACK = profile("fallback", ["kiro"], { standard: { connectorId: "claude" } })
    const NONE = profile("none", [], { standard: { connectorId: "kiro" }, tasks: [] })
    const s = await setup(t, { state: [FALLBACK, HOME, NONE], projects: { one: "home" } })
    const c = await s.open()
    const id = await c.work("one", "claude", "before the block")
    await c.until((m) => m.type === "turn_end")
    await wait(100)
    await c.change(assign("fallback", "one", s.at))
    await c.until((m) => m.type === "session_blocked")
    await wait(200)
    assert.ok(!c.messages().some((m) => m.type === "connector_changed" || m.type === "session_continued"))
    const from = await s.mark("claude")
    // The blocked connector itself is no way out, and neither is one that is off, too.
    c.clear()
    c.send({ type: "switch_connector", connectorId: "claude" })
    await c.error(/already/)
    await c.change(assign("none", "one", s.at))
    c.clear()
    c.send({ type: "switch_connector", connectorId: "kiro" })
    await c.error(/does not allow Kiro/)
    assert.equal(await s.starts("kiro"), 0)
    await c.change(assign("fallback", "one", s.at))
    // Allowed: the conversation moves, under the id the page knows it by.
    c.clear()
    c.send({ type: "switch_connector", connectorId: "kiro" })
    const changed = await c.until((m) => m.type === "connector_changed")
    assert.deepEqual([changed.connectorId, changed.sessionId], ["kiro", id])
    await c.until((m) => m.type === "sessions" && m.sessions.some((x) => x.connectorId === "kiro"))
    const [stored] = JSON.parse(await readFile(s.at("sessions.json"), "utf8")).sessions
    assert.deepEqual([stored.connectorId, stored.handoverFrom, stored.tangoId], ["kiro", "Claude", id])
    c.clear()
    c.prompt("kiro", "after the block")
    await c.until((m) => m.type === "turn_end")
    assert.match(c.text(), /This conversation was held with Claude until now\. You are Kiro/)
    assert.ok(c.text().includes("User: before the block"))
    // Nothing went to the blocked connector, and its process did not start again.
    assert.deepEqual(await s.heard("claude", from), [])
    assert.equal(await s.starts("claude"), 1)
  })

  test("a blocked session shows its stored transcript without its connector, and goes on when allowed", async (t) => {
    const s = await setup(t, { state: [STUCK, HOME], projects: { one: "home" } })
    let c = await s.open()
    const id = await c.work("one", "claude", "remember this")
    await c.until((m) => m.type === "turn_end")
    // Its transcript is stored right after.
    await wait(100)
    await c.change(assign("work", "one", s.at))
    await s.restart()
    const before = await s.starts("claude")

    c = await s.open()
    c.send({ type: "open_session", connectorId: "claude", sessionId: id })
    const history = await c.until((m) => m.type === "history")
    assert.match(JSON.stringify(history), /echo: remember this/)
    assert.match((await c.until((m) => m.type === "session_blocked")).message, /does not allow Claude/)
    for (const message of [
      { type: "prompt", connectorId: "claude", text: "more" },
      // Not with a connector that the page names instead, either.
      { type: "prompt", connectorId: "kiro", text: "more" },
      { type: "fork", point: 0 },
      { type: "set_option", optionId: "model", value: "small" },
    ]) {
      c.clear()
      c.send(message)
      await c.error(/does not allow Claude/)
    }
    assert.equal(await s.starts("claude"), before)
    // Allowed again: the same session loads and answers.
    c.clear()
    await c.change(assign("home", "one", s.at))
    await c.until((m) => m.type === "session" && m.sessionId === id)
    c.prompt("claude", "back")
    await c.said(/echo: back/)
    // And deleting a blocked one does not start it.
    await c.until((m) => m.type === "turn_end")
    await wait(100)
    await c.change(assign("work", "one", s.at))
    await s.restart()
    const started = await s.starts("claude")
    c = await s.open()
    c.send({ type: "delete_session", connectorId: "claude", sessionId: id })
    await c.until((m) => m.type === "sessions" && m.sessions.length === 0)
    await wait(300)
    assert.equal(await s.starts("claude"), started)
  })

  test("an open session is refused prompts, forks and settings once it is blocked", async (t) => {
    const s = await setup(t, { state: [STUCK, HOME], projects: { one: "home" } })
    const c = await s.open()
    await c.work("one", "claude", "hi")
    const { point } = await c.until((m) => m.type === "fork_point")
    await c.until((m) => m.type === "turn_end")
    await c.change(assign("work", "one", s.at))
    for (const message of [
      { type: "prompt", connectorId: "claude", text: "more" },
      { type: "fork", point },
      { type: "set_option", optionId: "model", value: "small" },
    ]) {
      c.clear()
      c.send(message)
      await c.error(/does not allow Claude/)
    }
  })

  test("two projects with different profiles at the same time", async (t) => {
    const s = await setup(t, { state: [WORK, HOME], projects: { one: "work", two: "home" } })
    const [work, home] = [await s.open(), await s.open()]
    await Promise.all([work.work("one", "kiro", "show note"), home.work("two", "claude", "show note")])
    await Promise.all([work, home].map((c) => c.until((m) => m.type === "turn_end")))
    for (const c of [work, home]) assert.match(c.text(), /find it, fix it|find it; fix it|find it[\s\S]*fix it/)
    const doc = async (c) => readFile(/read (\S+) first/.exec(c.text())[1], "utf8")
    const [workDoc, homeDoc] = [await doc(work), await doc(home)]
    assert.match(workDoc, /Connectors: `kiro` \(Kiro\)\.[\s\S]*### find it\n\n- connector: `kiro`\n\n?### fix it\n\n- connector: `kiro`\n[\s\S]*Test it/)
    assert.doesNotMatch(workDoc, /laude/)
    assert.match(homeDoc, /Connectors: `claude` \(Claude\)\.[\s\S]*### find it\n\n- connector: `claude`\n- `--model small`[\s\S]*### fix it\n\n- connector: `claude`\n- `--model big`\n- `--effort high`/)
    assert.doesNotMatch(homeDoc, /iro\b/)
    assert.deepEqual([(await s.heard("kiro")).filter((m) => / (one|two)$/.test(m)), (await s.heard("claude")).filter((m) => / (one|two)$/.test(m))].flat().filter((m) => m.startsWith("session/")), ["session/new one", "session/new two"])
  })

  test("the permissions are those of the profile, also for subsessions and sessions in the background", async (t) => {
    const s = await setup(t, { state: [WORK, HOME], projects: { one: "home", two: "work" } })
    const c = await s.open()
    assert.match(await c.change({ type: "update_profile", id: "home", changes: { autoApprove: { kinds: "all" } } }), /Expected autoApprove/)
    await c.work("one", "claude", "tango spawn claude 'later permission'")
    await c.said(/Started subsession/)
    assert.equal(await c.change({ type: "update_profile", id: "home", changes: { autoApprove: { kinds: ["execute"], mcp: {} } } }), "saved")
    c.send({ type: "set_cwd", path: s.at("two") })
    await c.until((m) => m.type === "session" && m.connectorId === "kiro")
    await c.until((m) => m.type === "sessions" && m.sessions.find((e) => e.parent && e.preview?.includes("allow_once")))
    // A session of the other profile is still asked.
    c.clear()
    c.prompt("kiro", "permission")
    await c.until((m) => m.type === "permission_request")
    assert.ok(!c.messages().some((m) => m.type === "permission_answered"))
  })

  test("subsessions that are off are not told of and refused", async (t) => {
    const s = await setup(t, { state: [HOME] })
    const c = await s.open()
    await c.work("one", "claude", "show note")
    await c.said(/Your session key is \S+\./)
    const key = /Your session key is (\S+)\./.exec(c.text())[1]
    await c.change({ type: "update_profile", id: "home", changes: { subsessions: false } })
    c.clear()
    c.prompt("claude", "show note")
    await c.said(/no subsession note/)
    // An agent that kept its key is refused.
    const body = JSON.stringify({ key, action: "spawn", target: "claude", text: "x" })
    const answer = await fetch(`${s.url()}/api/subsessions`, { method: "POST", body })
    assert.match((await answer.json()).error, /Subsessions are off/)
  })

  test("a profile that blocks a session stops its reply, on screen and in the background", async (t) => {
    const s = await setup(t, { state: [profile("both", ["claude", "kiro"]), WORK, HOME], projects: { one: "both", two: "both" } })
    const c = await s.open()
    const id = await c.work("one", "claude", "slow")
    await c.said(/chunk 1 /)
    await c.change(assign("work", "one", s.at))
    await c.until((m) => m.type === "turn_end" && m.stopReason === "cancelled")
    assert.doesNotMatch(c.text(), /chunk 39/)
    // One that is allowed replies on.
    c.clear()
    c.send({ type: "new_session", connectorId: "kiro" })
    c.prompt("kiro", "slow")
    await c.said(/chunk 1 /)
    await c.change(assign("both", "one", s.at))
    await c.until((m) => m.type === "turn_end" && m.stopReason === "end_turn")
    // In the background.
    c.clear()
    c.send({ type: "open_session", connectorId: "claude", sessionId: id })
    await c.until((m) => m.type === "session" && m.sessionId === id)
    c.clear()
    c.prompt("claude", "slow")
    await c.said(/chunk 1 /)
    c.send({ type: "new_session", connectorId: "kiro" })
    await c.until((m) => m.type === "session" && m.connectorId === "kiro")
    c.clear()
    const from = await s.mark("claude")
    await c.change(assign("work", "one", s.at))
    await c.until((m) => m.type === "sessions" && m.sessions.some((e) => e.id === id && e.state === null))
    // Stopped, not run to its end.
    await s.until("claude", "session/cancel", from)
  })

  test("a connector that is turned off asks first when it blocks sessions, and then stops its subsessions, not their parent", async (t) => {
    const s = await setup(t, { state: [BOTH, HOME], projects: { one: "both" } })
    const c = await s.open()
    await c.work("one", "kiro", "tango spawn claude 'slow'")
    await c.said(/Started subsession/)
    await c.until((m) => m.type === "sessions" && m.sessions.some((e) => e.parent && e.state === "running"))
    await wait(200)
    const from = await s.mark("claude")
    const last = { type: "update_profile", id: "both", request: "r1", changes: { connectors: { claude: false } } }
    assert.deepEqual(await c.change(last), { sessions: 1, connectors: ["claude"] })
    assert.equal(c.messages().find((m) => m.type === "profile_saved").request, "r1")
    await wait(200)
    assert.deepEqual(await s.heard("claude", from), [])
    assert.deepEqual((await s.stored()).profiles[0], BOTH)
    assert.equal(await c.change({ ...last, confirmed: true }), "saved")
    await c.said(/got report stopped/)
    const child = c.messages().findLast((m) => m.type === "sessions").sessions.find((e) => e.parent)
    c.prompt("kiro", `tango send ${child.id} 'more'`)
    await c.said(/failed: The profile Both does not allow Claude/)
    // An archived session is no reason to ask.
    c.send({ type: "archive_session", connectorId: "claude", sessionId: child.id, archived: true })
    await c.until((m) => m.type === "sessions" && m.sessions.some((e) => e.id === child.id && e.archived))
    await c.change({ type: "update_profile", id: "both", changes: { connectors: { claude: true } } })
    assert.equal(await c.change(last), "saved")
  })

  test("a session that has not started a conversation gets a connector that is allowed", async (t) => {
    const s = await setup(t, { state: [WORK, HOME], projects: { one: "home" } })
    const c = await s.open()
    c.send({ type: "start", connectorId: "claude" })
    await c.until((m) => m.type === "session" && m.connectorId === "claude")
    c.clear()
    await c.change(assign("work", "one", s.at))
    await c.until((m) => m.type === "session" && m.connectorId === "kiro")
    // And when another project is opened.
    await c.change(assign("home", "two", s.at))
    c.clear()
    c.send({ type: "set_cwd", path: s.at("two") })
    await c.until((m) => m.type === "session" && m.connectorId === "claude")
  })

  test("a connector that was picked for an empty session is replaced once it is not allowed", async (t) => {
    const s = await setup(t, { state: [BOTH, HOME], projects: { one: "both" } })
    const c = await s.open()
    c.send({ type: "start", connectorId: "kiro" })
    await c.until((m) => m.type === "session" && m.connectorId === "kiro")
    await c.change(assign("home", "one", s.at))
    await c.until((m) => m.type === "session" && m.connectorId === "claude")
  })

  test("the start ahead and the settings' lists skip what no profile allows", async (t) => {
    const s = await setup(t, { state: [WORK], warmAgents: true })
    const c = await s.open()
    c.send({ type: "refresh_lists", connectorId: "claude" })
    assert.match((await c.until((m) => m.type === "lists_refreshed")).error, /No profile allows Claude/)
    c.send({ type: "get_efforts", connectorId: "claude", model: "big" })
    assert.match((await c.until((m) => m.type === "efforts")).error, /No profile allows Claude/)
    for (let i = 0; i < 50 && (await s.starts("kiro")) === 0; i++) await wait(100)
    assert.equal(await s.starts("kiro"), 1)
    assert.equal(await s.starts("claude"), 0)
  })

  test("a file that cannot be read allows nothing", async (t) => {
    const s = await setup(t, { state: "{ broken" })
    const c = await s.open()
    c.prompt("claude", "hi")
    await c.error(/Could not read the profiles/)
    assert.equal(await s.starts("claude"), 0)
    assert.equal(await readFile(s.at("profiles.json"), "utf8"), "{ broken")
  })

  // What a blocked connector must not receive, whichever way it is tried.

  test("the folder of another project is refused, however it is linked or written", async (t) => {
    const s = await setup(t, { state: [WORK, HOME], projects: { one: "work", two: "home" } })
    await mkdir(path.join(s.at("one"), "sub", "deep"), { recursive: true })
    await symlink(s.at("one"), s.at("link"))
    await symlink(path.join(s.at("one"), "sub"), path.join(s.at("two"), "inner"))
    const names = [s.at("one"), path.join(s.at("one"), "sub"), s.dir, s.at("link"), path.join(s.at("link"), "sub", "deep"), path.join(s.at("two"), "inner")]
    if (existsSync(s.at("ONE"))) names.push(s.at("ONE"), path.join(s.at("ONE"), "SUB"))
    for (const folder of names) {
      await link(s.at, { two: [folder] })
      const c = await s.open()
      c.send({ type: "set_cwd", path: s.at("two") })
      c.prompt("claude", "secret")
      await c.error(folder === s.dir ? /contains a folder of the project one: the profile Work does not allow Claude/ : /belongs to the project one: the profile Work does not allow Claude/)
      c.socket.close()
    }
    // As the working folder: the project itself, however it is written, and the folder around it.
    await link(s.at, {})
    for (const folder of names.filter((n) => [s.at("one"), s.at("ONE"), s.at("link"), s.dir].includes(n))) {
      const c = await s.open()
      c.send({ type: "set_cwd", path: folder })
      const { path: cwd } = await c.until((m) => m.type === "cwd")
      if (cwd !== s.at("one")) await c.change({ type: "set_project_profile", root: cwd, id: "home" })
      c.clear()
      c.prompt("claude", "secret")
      await c.error(/project one: the profile Work does not allow Claude|^The profile Work does not allow Claude/)
      c.socket.close()
    }
    assert.deepEqual(await s.heard("claude"), [])
  })

  // Projects inside projects: h is the home folder, h/repos a project in it, with work and mine in that.

  const NESTED = { h: "h", repos: "h/repos", work: "h/repos/work", mine: "h/repos/mine" }
  const nested = (more = {}, folders = {}) => async (at) => {
    const all = { ...NESTED, ...more }
    for (const folder of Object.values(all)) await mkdir(at(folder), { recursive: true })
    await writeFile(at("projects.json"), JSON.stringify({
      projects: Object.entries(all).map(([name, root]) => ({ id: name, name, root: at(root), folders: (folders[name] ?? []).map(at), createdAt: "2026-01-01" })),
    }))
  }
  /** Prompts a connector in a folder: null when its agent got the folder and the prompt, else why it got neither. */
  const attempt = async (s, folder, connectorId) => {
    const from = await s.mark(connectorId)
    const c = await s.open()
    c.send({ type: "set_cwd", path: s.at(folder) })
    await c.until((m) => m.type === "cwd" && m.path === s.at(folder))
    c.prompt(connectorId, "secret")
    const end = await c.until((m) => m.type === "turn_end" || m.type === "error")
    const got = (await s.heard(connectorId, from)).filter((m) => /^session\/(new|load|prompt)/.test(m))
    c.socket.close()
    if (end.type === "turn_end") assert.ok(got.includes(`session/new ${path.basename(folder)}`) && got.includes("session/prompt secret"), got.join())
    else assert.deepEqual(got, [], `${folder} ${connectorId}`)
    return end.type === "turn_end" ? null : end.message
  }

  for (const state of [[WORK, HOME], [HOME, WORK]]) {
    test(`a folder follows the innermost project, whatever those around it have (first profile: ${state[0].name})`, async (t) => {
      const s = await setup(t, { state, prepare: nested() })
      for (const h of [null, "work", "home"]) for (const repos of [null, "work", "home"]) for (const work of [null, "work"]) for (const mine of [null, "home"]) {
        const chosen = { h, repos, work, mine }
        const what = JSON.stringify(chosen)
        await s.put(state, Object.fromEntries(Object.entries(chosen).filter(([, id]) => id).map(([name, id]) => [NESTED[name], id])))
        // Claude is on in Home only, and Kiro in Work only.
        const claude = (name) => (chosen[name] ?? state[0].id) === "home"
        for (const name of ["work", "mine"]) {
          const [on, off] = claude(name) ? ["claude", "kiro"] : ["kiro", "claude"]
          assert.equal(await attempt(s, NESTED[name], on), null, `${name} ${what}`)
          assert.match(await attempt(s, NESTED[name], off), /^The profile (Work|Home) does not allow/, `${name} ${what}`)
        }
        // Around both: its own profile and those of the projects in it.
        const refused = await attempt(s, NESTED.repos, "claude")
        if (!claude("repos")) assert.match(refused, /^The profile Work does not allow Claude/, what)
        else if (claude("work") && claude("mine")) assert.equal(refused, null, what)
        else assert.match(refused, /contains a folder of the project (work|mine): the profile Work does not allow Claude/, what)
      }
    })
  }

  test("a session around other projects needs all of them, and says how many do not allow it", async (t) => {
    const s = await setup(t, { state: [WORK, HOME], prepare: nested() })
    const put = (repos, work, mine) => s.put([WORK, HOME], { [NESTED.h]: "home", [NESTED.repos]: repos, [NESTED.work]: work, ...(mine ? { [NESTED.mine]: mine } : {}) })
    await put("home", "home", "home")
    assert.equal(await attempt(s, NESTED.h, "claude"), null)
    assert.equal(await attempt(s, NESTED.repos, "claude"), null)
    await put("home", "work", "home")
    assert.match(await attempt(s, NESTED.h, "claude"), /contains a folder of the project work: the profile Work does not allow Claude$/)
    await put("home", "home")
    assert.match(await attempt(s, NESTED.repos, "claude"), /contains a folder of the project mine: the profile Work does not allow Claude$/)
    await put("work", "work")
    assert.match(await attempt(s, NESTED.h, "claude"), /contains a folder of the project \w+: .*\. It contains folders of 3 such projects$/)
  })

  test("a subfolder without a project belongs to the project around it, and one with a project does not", async (t) => {
    const s = await setup(t, {
      state: [WORK, HOME], projects: { [NESTED.h]: "home", [NESTED.work]: "work", [NESTED.mine]: "home", "h/repos/work/own": "home", x: "home" },
      prepare: async (at) => {
        await mkdir(at("h/repos/work/sub"), { recursive: true })
        await nested({ own: "h/repos/work/own", x: "x" }, { x: ["h/repos/work/sub"] })(at)
      },
    })
    assert.match(await attempt(s, "x", "claude"), /sub belongs to the project work: the profile Work does not allow Claude/)
    assert.equal(await attempt(s, "h/repos/work/own", "claude"), null)
  })

  test("a linked folder follows the project around it too, chosen profile or not", async (t) => {
    const s = await setup(t, {
      state: [WORK, HOME],
      prepare: async (at) => {
        await mkdir(at("h/repos/lib"), { recursive: true })
        await nested({ x: "x", y: "y" }, { x: ["h/repos/lib"] })(at)
      },
    })
    const { repos, h } = NESTED
    const blocked = /lib belongs to the project repos: the profile Work does not allow Claude/
    // The project around it has the first profile.
    await s.put([WORK, HOME], { x: "home", [h]: "home" })
    assert.match(await attempt(s, "x", "claude"), blocked)
    await s.put([HOME, WORK], { x: "home", [h]: "work" })
    assert.equal(await attempt(s, "x", "claude"), null)
    // Or a chosen one. Only the innermost one counts.
    await s.put([HOME, WORK], { x: "home", [repos]: "work" })
    assert.match(await attempt(s, "x", "claude"), blocked)
    await s.put([WORK, HOME], { x: "home", [repos]: "home" })
    assert.equal(await attempt(s, "x", "claude"), null)
    // Nor is it linked.
    await s.put([WORK, HOME], { x: "home", y: "home" })
    const c = await s.open()
    c.send({ type: "add_project_folder", id: "y", path: s.at("h/repos/lib") })
    await c.error(blocked)
    // The same folder in two projects: either one blocks.
    await nested({ x: "x", y: "y" }, { x: ["h/repos/lib"], y: ["h/repos/lib"] })(s.at)
    await s.put([WORK, HOME], { x: "home", y: "work", [repos]: "home" })
    assert.match(await attempt(s, "x", "claude"), /lib belongs to the project y: the profile Work does not allow Claude/)
    assert.match(await attempt(s, "y", "kiro"), /lib belongs to the project x: the profile Home does not allow Kiro/)
    await s.put([WORK, HOME], { x: "home", [repos]: "home" })
    assert.match(await attempt(s, "x", "claude"), /lib belongs to the project y: the profile Work does not allow Claude/)
  })

  test("projects.json that is damaged or gone refuses once blocking is on, and stays as it is", async (t) => {
    const list = (at) => ({ projects: ["one", "two"].map((name) => ({ id: name, name, root: at(name), folders: name === "one" ? [at("lib")] : [at("lib")], createdAt: "2026-01-01" })) })
    const damage = {
      "cut off": (text) => text.slice(0, 60),
      "one bad entry": (text) => JSON.stringify({ projects: JSON.parse(text).projects.map((p) => (p.id === "one" ? { ...p, folders: "lib" } : p)) }),
      missing: () => null,
    }
    for (const [what, change] of Object.entries(damage)) {
      const s = await setup(t, {
        state: [WORK, HOME], projects: { one: "work", two: "home" },
        prepare: async (at) => (await mkdir(at("lib")), writeFile(at("projects.json"), JSON.stringify(list(at)))),
      })
      assert.match(await attempt(s, "two", "claude"), /lib belongs to the project one/, what)
      const broken = change(await readFile(s.at("projects.json"), "utf8"))
      if (broken === null) await rm(s.at("projects.json"))
      else await writeFile(s.at("projects.json"), broken)
      for (const restart of [false, true]) {
        if (restart) await s.restart()
        const c = await s.open()
        await c.until((m) => m.type === "sessions")
        c.send({ type: "create_project", name: "new", folder: s.at("home"), profileId: "home" })
        await c.until((m) => m.type === "error")
        assert.match(await attempt(s, "two", "claude"), /projects/, what)
        assert.equal(existsSync(s.at("projects.json")) ? await readFile(s.at("projects.json"), "utf8") : null, broken, what)
      }
    }
  })

  test("a worktree whose session is lost with sessions.json is refused, and kept", async (t) => {
    const tree = (at) => path.join(at("projects"), "_worktrees", "one", "t")
    const s = await setup(t, {
      state: [WORK, HOME], projects: { one: "work", two: "home" },
      prepare: async (at) => {
        await mkdir(path.join(tree(at), "one"), { recursive: true })
        await link(at, { two: [path.join(tree(at), "one")] })
        await writeFile(at("sessions.json"), JSON.stringify({ sessions: [{
          connectorId: "kiro", sessionId: "s", cwd: at("one"), createdIn: tree(at), title: null, updatedAt: "2026-01-01",
          worktree: { id: "t", branch: "tango/t", dir: tree(at), repos: [{ repo: at("one"), path: path.join(tree(at), "one"), base: "x" }] },
        }] }))
      },
    })
    assert.match(await attempt(s, "two", "claude"), /belongs to the project one: the profile Work does not allow Claude/)
    const broken = (await readFile(s.at("sessions.json"), "utf8")).slice(0, 80)
    await writeFile(s.at("sessions.json"), broken)
    await s.restart()
    assert.match(await attempt(s, "two", "claude"), /no session has it, so its project is not known/)
    assert.ok(existsSync(path.join(tree(s.at), "one")))
    const copy = (await readdir(s.dir)).find((name) => name.startsWith("sessions.json.damaged-"))
    assert.equal(await readFile(s.at(copy), "utf8"), broken)
  })

  test("a page is told why the profiles cannot be read, with the path", async (t) => {
    const s = await setup(t, { state: "{ broken" })
    const c = await s.open()
    const hello = await c.until((m) => m.type === "hello")
    assert.equal(hello.profiles, null)
    assert.ok(hello.profilesError.includes(s.at("profiles.json")), hello.profilesError)
  })

  test("the folder of a project whose profile is gone, and unreadable projects, are refused", async (t) => {
    const s = await setup(t, { state: [HOME, WORK], projects: { one: "gone" }, prepare: (at) => link(at, { two: [at("one")] }) })
    const c = await s.open()
    c.send({ type: "set_cwd", path: s.at("two") })
    c.prompt("claude", "secret")
    await c.error(/belongs to the project one: its profile no longer exists/)
    await writeFile(s.at("projects.json"), "{ broken")
    c.clear()
    c.prompt("claude", "secret")
    await c.error(/Could not read the projects/)
    assert.deepEqual(await s.heard("claude"), [])
  })

  test("a project that no session can start in says why", async (t) => {
    const s = await setup(t, {
      state: [WORK, HOME, BOTH], projects: { one: "work", two: "home", three: "both" },
      prepare: async (at) => (await mkdir(at("three")), link(at, { two: [at("one")] })),
    })
    const c = await s.open()
    c.send({ type: "set_cwd", path: s.at("three") })
    c.send({ type: "start", connectorId: "kiro" })
    await c.until((m) => m.type === "session")
    c.clear()
    c.send({ type: "set_cwd", path: s.at("two") })
    assert.match((await c.until((m) => m.type === "session_blocked")).message, /project one: the profile Work does not allow Claude/)
    // Once it may, one starts.
    await c.change(use("work", "claude"))
    await c.until((m) => m.type === "session" && m.connectorId === "claude")
  })

  test("a folder that has a profile but is no project counts too", async (t) => {
    const s = await setup(t, { state: [WORK, HOME], projects: { extra: "work", two: "home" }, prepare: (at) => mkdir(at("extra")) })
    await link(s.at, { two: [s.at("extra")] })
    const c = await s.open()
    c.send({ type: "set_cwd", path: s.at("two") })
    c.prompt("claude", "secret")
    await c.error(/belongs to the project extra: the profile Work does not allow Claude/)
    assert.deepEqual(await s.heard("claude"), [])
  })

  test("a worktree belongs to its session's project, and to the projects of its repository", async (t) => {
    const stored = (at, root, repo) => ({
      connectorId: "kiro", sessionId: "s", cwd: at(root), createdIn: at("tree"), title: null, updatedAt: "2026-01-01",
      worktree: { id: "t", branch: "tango/t", dir: at("tree"), repos: [{ repo: at(repo), path: path.join(at("tree"), "one"), base: "x" }] },
    })
    // The last: a worktree of a repository that is not in a project any more.
    for (const [root, repo] of [["one", "one"], ["three", "one"], ["one", "extra"]]) {
      const s = await setup(t, {
        state: [WORK, HOME, BOTH], projects: { one: "work", two: "home", three: "both" },
        prepare: async (at) => {
          await mkdir(path.join(at("tree"), "one"), { recursive: true })
          await writeFile(at("sessions.json"), JSON.stringify({ sessions: [stored(at, root, repo)] }))
          await link(at, { two: [path.join(at("tree"), "one")] })
        },
      })
      const c = await s.open()
      c.send({ type: "set_cwd", path: s.at("two") })
      c.prompt("claude", "secret")
      await c.error(/belongs to the project one: the profile Work does not allow Claude/)
      assert.deepEqual(await s.heard("claude"), [])
    }
  })

  test("a folder of another project is not linked, and nothing changes", async (t) => {
    const s = await setup(t, { state: [WORK, HOME], projects: { one: "work", two: "home" } })
    const c = await s.open()
    await c.work("two", "claude", "hi")
    await c.until((m) => m.type === "turn_end")
    await mkdir(path.join(s.at("one"), "sub"))
    const from = await s.mark("claude")
    const before = await readFile(s.at("projects.json"), "utf8")
    for (const message of [
      { type: "add_project_folder", id: "two", path: path.join(s.at("one"), "sub") },
      { type: "create_project", name: "new", folder: s.at("one"), profileId: "home" },
      { type: "create_project", name: "new", location: s.at("one"), profileId: "home" },
    ]) {
      c.clear()
      c.send(message)
      await c.error(/belongs to the project one: the profile Work does not allow Claude/)
    }
    assert.equal(await readFile(s.at("projects.json"), "utf8"), before)
    assert.ok(!existsSync(path.join(s.at("one"), "new")))
    assert.deepEqual(await s.heard("claude", from), [])
  })

  test("a session is closed when a project that does not allow its connector gets its folder", async (t) => {
    const s = await setup(t, { state: [HOME, BOTH], projects: { one: "home", two: "both" } })
    const [c, other] = [await s.open(), await s.open()]
    await c.work("two", "kiro", "hi")
    await c.until((m) => m.type === "turn_end")
    other.send({ type: "add_project_folder", id: "one", path: s.at("two") })
    await c.until((m) => m.type === "session_blocked" && /project one: the profile Home does not allow Kiro/.test(m.message))
    await s.until("kiro", "session/close")
  })

  test("profiles.json that is gone allows nothing, also after a restart", async (t) => {
    const s = await setup(t)
    let c = await s.open()
    await c.work("one", "claude", "hi")
    await c.until((m) => m.type === "turn_end")
    await rm(s.at("profiles.json"))
    const from = await s.mark("claude")
    c.prompt("claude", "secret")
    await c.error(/are gone, so no connector is allowed/)
    assert.match(await c.change({ type: "add_profile", id: "x", name: "X" }), /are gone/)
    await s.restart()
    c = await s.open()
    c.prompt("claude", "secret")
    await c.error(/are gone, so no connector is allowed/)
    assert.ok(!existsSync(s.at("profiles.json")))
    assert.deepEqual((await s.heard("claude", from)).filter((m) => m !== "session/close"), [])
  })

  test("the first start makes no profile without the user's settings", async (t) => {
    const s = await setup(t, { prepare: (at) => writeFile(at("settings.json"), "{ broken") })
    let c = await s.open()
    c.prompt("claude", "secret")
    await c.error(/could not read the settings/)
    // Nor are the settings lost to a change.
    c.send({ type: "set_settings", settings: { theme: "dark" } })
    await c.error(/Could not save the settings/)
    assert.equal(await readFile(s.at("settings.json"), "utf8"), "{ broken")
    assert.ok(!existsSync(s.at("profiles.json")))
    assert.deepEqual(await s.heard("claude"), [])
    await writeFile(s.at("settings.json"), JSON.stringify({ autoApprove: { kinds: ["read"], mcp: {} } }))
    await s.restart()
    assert.deepEqual((await s.stored()).profiles[0].autoApprove.kinds, ["read"])
  })

  test("one entry that cannot be read makes the whole file unreadable, and it stays as it is", async (t) => {
    const state = (profiles, projects, shared) => (at) => file(at, profiles, projects, shared)
    const find = (pick) => ({ ...WORK, tasks: [{ ...TASKS[0], pick }, TASKS[1]] })
    for (const [what, make] of Object.entries({
      "no name": state([{ ...WORK, name: "" }, HOME], { one: "work" }),
      "an id that is no text": state([{ ...WORK, id: 7 }, HOME], { one: "work" }),
      "an unknown colour": state([{ ...WORK, color: "beige" }, HOME], { one: "work" }),
      "a task's model without a connector": state([HOME, find({ model: "big" })]),
      "a task's model that is none": state([HOME, find(null)]),
      "two tasks with one id": state([HOME, { ...WORK, tasks: [TASKS[0], TASKS[0]] }]),
      "tasks that are no list": state([HOME, { ...WORK, tasks: { find: { connectorId: "claude" } } }]),
      "a model for new sessions that is none": state([HOME, { ...WORK, standard: { model: "big" } }]),
      "task models without a model for new sessions": state([HOME, { ...WORK, standard: null }]),
      "something unknown": state([HOME, { ...WORK, more: true }]),
      "no connector switches": state([HOME, { ...WORK, connectors: undefined }]),
      "a list of connectors": state([HOME, { ...WORK, connectors: ["kiro"] }]),
      "a switch that is not on or off": state([HOME, { ...WORK, connectors: { claude: "off", kiro: true } }]),
      "an unknown approval": state([HOME, { ...WORK, autoApprove: { kinds: ["everything"], mcp: {} } }]),
      "no approval": state([HOME, { ...WORK, autoApprove: undefined }]),
      "a task with a level": state([HOME, { ...WORK, tasks: [{ id: "find", name: "x", level: "x" }, TASKS[1]] }]),
      "stars that are no list": state([HOME, { ...WORK, favouriteModels: { kiro: "big" } }]),
      "stars that are listed empty": state([HOME, { ...WORK, favouriteAgents: { kiro: [] } }]),
      "tasks beside the profiles": state([HOME, WORK], {}, { tasks: [] }),
      "levels beside the profiles": state([HOME, WORK], {}, { levels: [{ id: "light", name: "Light" }] }),
      "subsessions that are not on or off": state([HOME, { ...WORK, subsessions: "no" }]),
      "the step of an earlier version": state([HOME, WORK], {}, { choose: true }),
      "two with one id": state([HOME, { ...WORK, id: "home" }]),
      "a choice that is no text": state([HOME], { one: 7 }),
      "no choices": state([HOME], {}, { projects: undefined }),
      "no profiles": state([]),
    })) {
      let text
      const s = await setup(t, { prepare: (at) => writeFile(at("profiles.json"), (text = make(at))) })
      const c = await s.open()
      c.prompt("claude", "secret")
      await c.error(/Could not read the profiles/)
      assert.match(await c.change({ type: "update_profile", id: "home", changes: { name: "Mine" } }), /Could not read/, what)
      assert.equal(await readFile(s.at("profiles.json"), "utf8"), text, what)
      assert.deepEqual(await s.heard("claude"), [], what)
    }
  })

  test("a project whose profile is not there any more has none, not the first one", async (t) => {
    const s = await setup(t, { state: [HOME], projects: { one: "work" } })
    const c = await s.open()
    c.prompt("claude", "secret")
    await c.error(/profile of this project no longer exists/)
    assert.deepEqual(await s.heard("claude"), [])
  })

  test("a block closes idle sessions, those in the background and subsessions, and stops the process", async (t) => {
    const s = await setup(t, { state: [BOTH, WORK, HOME], projects: { one: "both", two: "home" } })
    const c = await s.open()
    // An idle one that waits for a subsession, in the background, and an idle one on screen.
    await c.work("one", "claude", "tango spawn claude 'slow'")
    await c.said(/Started subsession/)
    await c.until((m) => m.type === "turn_end")
    c.send({ type: "new_session", connectorId: "claude" })
    c.prompt("claude", "hi")
    await c.said(/echo: hi/)
    await wait(100)
    const { pid } = await s.until("claude", "start")
    const sessions = [...new Set((await s.got("claude")).filter((m) => m.method === "session/prompt").map((m) => m.params.sessionId))]
    assert.equal(sessions.length, 3)
    const from = await s.mark("claude")
    await c.change(assign("work", "one", s.at))
    await c.until((m) => m.type === "session_blocked")
    await wait(300)
    const closed = (await s.got("claude", from)).filter((m) => m.method === "session/close").map((m) => m.params.sessionId)
    assert.deepEqual(closed.sort(), sessions.sort())
    assert.deepEqual((await s.heard("claude", from)).filter((m) => !["session/close", "session/cancel"].includes(m)), [])
    // Home still allows it: its process goes on.
    process.kill(pid, 0)
    await c.change(use("both", "kiro"))
    await c.change(use("home", "kiro"))
    await wait(1500)
    assert.throws(() => process.kill(pid, 0), /ESRCH/)
  })

  test("a prompt that waits after a stop is not sent once the session is blocked", async (t) => {
    // Told of the change, or not (another server made it).
    for (const told of [true, false]) {
      const s = await setup(t, { state: [WORK, HOME], projects: { one: "home" } })
      const c = await s.open()
      await c.work("one", "claude", "slow")
      await c.said(/chunk 1 /)
      c.send({ type: "cancel" })
      await c.until((m) => m.type === "turn_end")
      const from = await s.mark("claude")
      c.clear()
      c.prompt("claude", "secret")
      await wait(100)
      if (told) {
        await c.change(assign("work", "one", s.at))
        await c.until((m) => m.type === "turn_end")
      } else {
        await s.put([WORK, HOME], { one: "work" })
        await c.error(/The profile Work does not allow Claude/)
      }
      await wait(600)
      assert.deepEqual(await s.heard("claude", from), told ? ["session/close"] : [])
    }
  })

  test("a stop calls off a prompt that waits", async (t) => {
    const s = await setup(t, { state: [HOME] })
    const c = await s.open()
    await c.work("one", "claude", "slow")
    await c.said(/chunk 1 /)
    c.send({ type: "cancel" })
    await c.until((m) => m.type === "turn_end")
    const from = await s.mark("claude")
    c.clear()
    c.prompt("claude", "never mind")
    await wait(100)
    c.send({ type: "cancel" })
    await c.until((m) => m.type === "turn_end" && m.stopReason === "cancelled")
    await wait(600)
    assert.deepEqual(await s.heard("claude", from), [])
    c.prompt("claude", "but this")
    await c.said(/echo: but this/)
  })

  test("every request is checked right before it is sent", async (t) => {
    // Another server changes the profiles: nothing but the check of each request sees it.
    const s = await setup(t, { state: [WORK, HOME], projects: { one: "home" } })
    const c = await s.open()
    await c.work("one", "claude", "hi")
    const { point } = await c.until((m) => m.type === "fork_point")
    await c.until((m) => m.type === "turn_end")
    await wait(100)
    await s.put([WORK, HOME], { one: "work" })
    const from = await s.mark("claude")
    for (const message of [
      { type: "fork", point },
      { type: "set_option", optionId: "model", value: "small" },
      { type: "prompt", connectorId: "claude", text: "secret" },
      { type: "prompt", connectorId: "claude", text: "/compact" },
    ]) {
      c.clear()
      c.send(message)
      await c.error(/The profile Work does not allow Claude/)
    }
    assert.deepEqual(await s.heard("claude", from), [])
    // Those that waited for the end of a reply, too.
    for (const queued of ["secret", "/compact"]) {
      await s.put([WORK, HOME], { one: "home" })
      c.clear()
      const before = await s.mark("claude")
      c.prompt("claude", "later hi")
      await s.until("claude", "session/prompt", before)
      c.prompt("claude", queued)
      await c.until((m) => m.type === "queue" && m.items.length === 1)
      const from = await s.mark("claude")
      await s.put([WORK, HOME], { one: "work" })
      await c.error(/The profile Work does not allow Claude/)
      assert.deepEqual(await s.heard("claude", from), [])
    }
  })

  test("a start is called off by a block, for the session on screen and for a subsession", async (t) => {
    const cases = [false, true].flatMap((child) => ["--slow-start=4000", "--slow-new=4000"].map((slow) => [child, slow]))
    await Promise.all(cases.map(async ([child, slow]) => {
      // Home still allows Claude: its process is not stopped, which would end the start too.
      const s = await setup(t, { state: [BOTH, HOME], projects: { one: "both" }, claude: ["--close", slow] })
      const c = await s.open()
      if (child) await c.work("one", "kiro", "tango spawn claude 'secret'")
      else c.send({ type: "start", connectorId: "claude" })
      const isNew = slow.startsWith("--slow-new")
      await s.until("claude", isNew ? "session/new" : "start")
      const at = Date.now()
      await c.change(use("both", "kiro"))
      if (child) await c.said(/failed:/)
      else await c.until((m) => m.type === "session" && m.connectorId === "kiro")
      assert.ok(Date.now() - at < 3500, "not waited for")
      // Nor does it get anything once it answers.
      await wait(4300 - (Date.now() - at))
      assert.deepEqual((await s.heard("claude")).slice(1), isNew ? ["session/new one", "session/close"] : [])
    }))
  })

  test("a start is checked again when it is done", async (t) => {
    const s = await setup(t, { state: [WORK, HOME], projects: { one: "home" }, claude: ["--close", "--slow-new=300"] })
    const c = await s.open()
    c.send({ type: "start", connectorId: "claude" })
    await s.until("claude", "session/new")
    await s.put([WORK, HOME], { one: "work" })
    await c.error(/The profile Work does not allow Claude/)
    await s.until("claude", "session/close")
    assert.ok(!c.messages().some((m) => m.type === "session"))
  })

  test("a start is checked again before the agent gets the folder", async (t) => {
    const s = await setup(t, { state: [WORK, HOME], projects: { one: "home" }, claude: ["--close", "--slow-start=300"] })
    const c = await s.open()
    c.send({ type: "start", connectorId: "claude" })
    await s.until("claude", "start")
    await s.put([WORK, HOME], { one: "work" })
    await c.error(/The profile Work does not allow Claude/)
    await wait(100)
    assert.deepEqual(await s.heard("claude"), ["start one"])
    // And before it gets a saved session.
    await s.put([WORK, HOME], { one: "home" })
    c.clear()
    const id = await c.work("one", "claude", "hi")
    await c.until((m) => m.type === "turn_end")
    await wait(100)
    await s.restart()
    const from = await s.mark("claude")
    const again = await s.open()
    again.send({ type: "open_session", connectorId: "claude", sessionId: id })
    await s.until("claude", "start", from)
    await s.put([WORK, HOME], { one: "work" })
    await again.error(/The profile Work does not allow Claude/)
    await wait(100)
    assert.deepEqual((await s.heard("claude", from)).filter((m) => m !== "session/close"), ["start one"])
  })

  test("a block ends a reply of an agent that does not answer", async (t) => {
    const s = await setup(t, { state: [WORK, HOME], projects: { one: "home" } })
    const c = await s.open()
    await c.work("one", "claude", "deaf")
    await s.until("claude", "session/prompt")
    await c.change(assign("work", "one", s.at))
    await c.until((m) => m.type === "turn_end" && m.stopReason === "cancelled")
  })

  test("a block withdraws the questions of a session", async (t) => {
    const s = await setup(t, { state: [WORK, HOME], projects: { one: "work" } })
    const c = await s.open()
    await c.work("one", "kiro", "permission")
    const { id } = await c.until((m) => m.type === "permission_request")
    await c.change(assign("home", "one", s.at))
    await c.until((m) => m.type === "permission_closed" && m.id === id)
    await c.until((m) => m.type === "turn_end" && m.stopReason === "cancelled")
  })

  test("a permission request is cancelled once its session is not allowed", async (t) => {
    const s = await setup(t, { state: [WORK, HOME], projects: { one: "home" } })
    const c = await s.open()
    await c.work("one", "claude", "later permission")
    await s.until("claude", "session/prompt")
    await s.put([WORK, HOME], { one: "work" })
    await c.said(/outcome: cancelled/)
    assert.ok(!c.messages().some((m) => m.type === "permission_request"))
  })

  test("a session whose folder is gone is deleted from the home folder, not from the project on screen", async (t) => {
    const s = await setup(t, { state: [WORK, HOME], projects: { one: "work", two: "home" } })
    let c = await s.open()
    const id = await c.work("two", "claude", "hi")
    await c.until((m) => m.type === "turn_end")
    await s.restart()
    await rm(s.at("two"), { recursive: true })
    const from = await s.mark("claude")
    c = await s.open()
    c.send({ type: "delete_session", connectorId: "claude", sessionId: id })
    await s.until("claude", "session/delete", from)
    assert.deepEqual(await s.heard("claude", from), ["start home", "session/delete"])
  })

  test("a page that comes back does not move what is still opening to another folder", async (t) => {
    const git = (dir, ...args) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { stdio: "pipe" })
    const s = await setup(t, {
      state: [WORK, HOME], projects: { one: "work", two: "home" },
      prepare: async (at) => {
        git(at("two"), "init", "-q")
        git(at("two"), "commit", "-q", "--allow-empty", "-m", "x")
      },
    })
    let c = await s.open("page")
    c.send({ type: "set_cwd", path: s.at("two") })
    await c.until((m) => m.type === "cwd")
    c.send({ type: "set_worktree", enabled: true })
    c.prompt("claude", "hi")
    await c.until((m) => m.type === "turn_end")
    const { id } = (await c.until((m) => m.type === "sessions" && m.sessions.length === 1)).sessions[0]
    c.send({ type: "archive_session", connectorId: "claude", sessionId: id, archived: true })
    c.clear()
    // Works on in the background, which keeps the connection; it leaves the archived one.
    c.send({ type: "set_worktree", enabled: false })
    c.send({ type: "new_session", connectorId: "claude" })
    await c.until((m) => m.type === "session")
    c.prompt("claude", "slow")
    await c.said(/chunk 1 /)
    for (let i = 0; i < 100 && existsSync(path.join(s.at("projects"), "_worktrees", "two")) && (await readdir(path.join(s.at("projects"), "_worktrees", "two"))).length > 0; i++) await wait(20)
    // From here on it takes a while to make its worktrees again.
    const hook = path.join(s.at("two"), ".git", "hooks", "post-checkout")
    await mkdir(path.dirname(hook), { recursive: true })
    await writeFile(hook, "#!/bin/sh\nsleep 0.8\n", { mode: 0o755 })
    const from = await s.mark("claude")
    // A prompt makes worktrees, 0.8 s; the archived session waits for it, and is opened after the page went.
    c.send({ type: "new_session", connectorId: "claude" })
    c.send({ type: "set_worktree", enabled: true })
    c.prompt("claude", "slow")
    c.send({ type: "open_session", connectorId: "claude", sessionId: id })
    await wait(300)
    c.socket.close()
    const trees = path.join(s.at("projects"), "_worktrees", "two")
    for (let i = 0; i < 200 && (await readdir(trees)).length < 2; i++) await wait(20)
    await wait(200)
    c = await s.open("page")
    assert.equal(c.messages()[0].type, "hello")
    assert.equal(c.messages()[0].cwd, s.at("one"))
    await wait(1200)
    const heard = await s.heard("claude", from)
    assert.ok(heard.includes("session/load two"), `it was opened: ${heard}`)
    assert.deepEqual(heard.filter((m) => m.endsWith(" one")), [])
  })

  test("a connector without session/close is not started again by a block", async (t) => {
    const s = await setup(t, { state: [WORK, HOME], projects: { one: "home" }, claude: [] })
    const c = await s.open()
    c.send({ type: "start", connectorId: "claude" })
    await c.until((m) => m.type === "session")
    await c.change(assign("work", "one", s.at))
    await c.until((m) => m.type === "session" && m.connectorId === "kiro")
    await wait(500)
    assert.deepEqual(await s.heard("claude"), ["start one", "session/new one"])
  })

  test("a session is deleted whole or not at all", async (t) => {
    const s = await setup(t, { state: [HOME] })
    const c = await s.open()
    const id = await c.work("one", "claude", "hi")
    await c.until((m) => m.type === "turn_end")
    await wait(100)
    const files = async () => [await readFile(s.at("sessions.json"), "utf8"), await readdir(s.at("transcripts"))]
    const before = await files()
    const from = await s.mark("claude")
    await writeFile(s.at("profiles.json"), "{ broken")
    c.send({ type: "delete_session", connectorId: "claude", sessionId: id })
    await c.error(/Could not read the profiles/)
    c.clear()
    c.send({ type: "delete_project", id: "two" })
    await c.error(/Could not read the profiles/)
    assert.deepEqual(await files(), before)
    assert.match(await readFile(s.at("projects.json"), "utf8"), /"two"/)
    assert.deepEqual(await s.heard("claude", from), [])
  })

  test("the instructions of an older Tango stay, those of deleted profiles go", async (t) => {
    const s = await setup(t, {
      state: [HOME, WORK],
      prepare: async (at) => {
        await mkdir(at("subsessions"))
        await writeFile(path.join(at("subsessions"), "subsessions.md"), "old")
      },
    })
    const c = await s.open()
    await c.change({ type: "remove_profile", id: "work" })
    for (let i = 0; i < 100 && existsSync(path.join(s.at("subsessions"), "subsessions-work.md")); i++) await wait(20)
    assert.deepEqual((await readdir(s.at("subsessions"))).filter((n) => n.endsWith(".md")).sort(), ["subsessions-home.md", "subsessions.md"])
  })

  test("a session in the background is told of its own profile's subsessions, not those on screen", async (t) => {
    const s = await setup(t, { state: [WORK, HOME], projects: { one: "home", two: "work" } })
    const c = await s.open()
    const there = await c.work("two", "kiro", "hi")
    await c.until((m) => m.type === "turn_end")
    c.send({ type: "set_cwd", path: s.at("one") })
    await c.until((m) => m.type === "session" && m.connectorId === "claude")
    c.clear()
    c.prompt("claude", "slow")
    await c.said(/chunk 1 /)
    c.prompt("claude", "later hi")
    await c.until((m) => m.type === "queue" && m.items.length === 1)
    const from = await s.mark("claude")
    c.send({ type: "open_session", connectorId: "kiro", sessionId: there })
    await c.until((m) => m.type === "cwd" && m.path === s.at("two"))
    assert.match(JSON.stringify((await s.until("claude", "session/prompt", from)).params), /subsessions-home\.md/)
  })

  test("reports for a blocked session wait until the user goes on with it", async (t) => {
    const s = await setup(t, { state: [BOTH, WORK], projects: { one: "both" } })
    const c = await s.open()
    await c.work("one", "claude", "tango spawn kiro 'slow'")
    await c.said(/Started subsession/)
    await c.until((m) => m.type === "turn_end")
    const from = await s.mark("claude")
    await c.change(assign("work", "one", s.at))
    await c.until((m) => m.type === "session_blocked")
    // Kiro is allowed: its subsession works on to its end.
    await c.until((m) => m.type === "sessions" && m.sessions.some((e) => e.parent && e.state === null && e.preview))
    await wait(200)
    assert.deepEqual(await s.heard("claude", from), ["session/close"])
    c.clear()
    await c.change(assign("both", "one", s.at))
    await c.until((m) => m.type === "session" && m.connectorId === "claude")
    await wait(300)
    assert.deepEqual(await s.heard("claude", from), ["session/close", "session/load one"])
    c.prompt("claude", "go on")
    await c.said(/got report done/)
  })

  test("a report that could not be sent goes with the next prompt", async (t) => {
    const s = await setup(t, { state: [BOTH, WORK], projects: { one: "both" } })
    const c = await s.open()
    await c.work("one", "claude", "tango spawn kiro 'later hi'")
    await c.until((m) => m.type === "turn_end")
    // Only the check before the prompt sees it.
    await s.put([BOTH, WORK], { one: "work" })
    const from = await s.mark("claude")
    await c.error(/The profile Work does not allow Claude/)
    assert.deepEqual(await s.heard("claude", from), [])
    await s.put([BOTH, WORK], { one: "both" })
    await wait(100)
    c.prompt("claude", "go on")
    await c.said(/got report done/)
  })

  test("a block ends a reply without sending the reports that came meanwhile", async (t) => {
    const s = await setup(t, { state: [BOTH, WORK], projects: { one: "both" } })
    const c = await s.open()
    await c.work("one", "claude", "tango spawn kiro 'later hi'")
    await c.until((m) => m.type === "turn_end")
    c.clear()
    c.prompt("claude", "slow")
    await c.until((m) => m.type === "sessions" && m.sessions.some((e) => e.parent && e.state === null && e.preview))
    await wait(100)
    await c.change(assign("work", "one", s.at))
    await c.until((m) => m.type === "turn_end" && m.stopReason === "cancelled")
    await wait(200)
    assert.deepEqual(c.messages().filter((m) => m.type === "error"), [])
    assert.deepEqual(c.messages().filter((m) => m.type === "user_text"), [])
  })

  // Tasks and the models of the profiles.

  test("tasks are added and deleted in one profile, and one without a model uses the model for new sessions", async (t) => {
    const s = await setup(t, { state: [{ ...HOME, standard: { connectorId: "claude", model: "small", effort: "low" } }, WORK] })
    const [c, other] = [await s.open(), await s.open()]
    assert.equal(await c.change({ type: "add_task", profileId: "home", id: "new" }), "saved")
    assert.deepEqual((await s.stored()).profiles.map((p) => p.tasks.at(-1)), [{ id: "new", name: "" }, WORK.tasks[1]])
    assert.deepEqual((await s.stored()).profiles.map((p) => p.tasks.map((task) => task.id)), [["find", "fix", "new"], ["find", "fix"]])
    // Other windows see it.
    const told = await other.until((m) => m.type === "profiles")
    assert.deepEqual(told.profiles[0].tasks.map((task) => task.id), ["find", "fix", "new"])
    assert.match(await c.change({ type: "add_task", profileId: "nobody", id: "x" }), /profile no longer exists/)
    assert.match(await c.change({ type: "add_task", profileId: "work", id: "new" }), /saved/)
    assert.match(await c.change({ type: "add_task", profileId: "home", id: "new" }), /task exists already/)
    await c.change({ type: "update_task", profileId: "home", id: "new", changes: { name: "look" } })
    await s.doc("home", /### look\n\n- connector: `claude`\n- `--model small`\n- `--effort low`/)
    await s.doc("work", /### find it\n\n- connector: `kiro`/)
    assert.doesNotMatch(await s.doc("work"), /### look/)
    // It follows the model for new sessions; null clears the model.
    await c.change({ type: "update_profile", id: "home", changes: { standard: { connectorId: "claude", model: "big" } } })
    await c.change({ type: "update_task", profileId: "home", id: "fix", changes: { pick: null } })
    assert.ok(!("pick" in (await s.stored()).profiles[0].tasks[1]))
    await s.doc("home", /### fix it\n\n- connector: `claude`\n- `--model big`\n\nTest it[\s\S]*### look\n\n- connector: `claude`\n- `--model big`/)
    assert.equal(await c.change({ type: "remove_task", profileId: "home", id: "fix" }), "saved")
    assert.deepEqual((await s.stored()).profiles.map((p) => p.tasks.map((task) => task.id)), [["find", "new"], ["find", "fix", "new"]])
    // What is stored can be read again.
    await s.restart()
    assert.deepEqual((await s.open()).messages()[0].profiles.profiles[0].tasks.map((task) => task.id), ["find", "new"])
  })

  test("the instructions change with a task and a model", async (t) => {
    const s = await setup(t, { state: [{ ...HOME, connectors: on("claude", "kiro") }, WORK] })
    const c = await s.open()
    await s.doc("home", /### find it\n\n- connector: `claude`\n- `--model small`/)
    // A task's model.
    await c.change({ type: "update_task", profileId: "home", id: "find", changes: { pick: { connectorId: "kiro", model: "big", effort: "low" } } })
    assert.match(await s.doc("home", /### find it\n\n- connector: `kiro`\n- `--model big`\n- `--effort low`/), /Connectors: `claude` \(Claude\), `kiro` \(Kiro\)/)
    assert.doesNotMatch(await s.doc("work"), /`--model|laude/)
    // A task's name and instructions, in its profile only.
    await c.change({ type: "update_task", profileId: "home", id: "find", changes: { name: "look", instructions: "Look well" } })
    await s.doc("home", /### look\n\n- connector: `kiro`\n[\s\S]*Look well/)
    assert.doesNotMatch(await s.doc("work"), /look/)
    await c.change({ type: "update_task", profileId: "home", id: "find", changes: { instructions: "" } })
    assert.ok(!("instructions" in (await s.stored()).profiles[0].tasks[0]))
    assert.equal((await s.stored()).profiles[0].tasks[0].pick.model, "big")
    await c.change({ type: "remove_task", profileId: "home", id: "fix" })
    await s.doc("home", /^(?![\s\S]*fix it)[\s\S]*### look/)
    await s.doc("work", /### fix it/)
  })

  test("a new session has the model and effort of its project's profile", async (t) => {
    const s = await setup(t, {
      // A process per session: settings of one do not show in the next.
      claude: [], kiro: [],
      state: [profile("home", ["claude"], { standard: { connectorId: "claude", model: "big", effort: "high" } }), profile("work", ["kiro", "claude"], { standard: { connectorId: "kiro", model: "small" } })],
      projects: { one: "home", two: "work" },
    })
    const c = await s.open()
    const value = (m, id) => m.options.find((o) => o.id === id)?.currentId
    const started = (connectorId) => c.until((m) => m.type === "session" && m.connectorId === connectorId)
    c.send({ type: "start" })
    assert.deepEqual(await c.until((m) => m.type === "connector_changed"), { type: "connector_changed", connectorId: "claude", sessionId: null })
    // The first thing the page hears of it has them.
    assert.equal(value(await started("claude"), "effortLevel"), "high")
    assert.deepEqual(await s.given("claude"), ["effortLevel high"])
    // The user picks another allowed model; the next session starts as the profile says, with the other settings.
    c.send({ type: "set_option", optionId: "autopilot", value: "off" })
    c.send({ type: "set_option", optionId: "model", value: "small" })
    await c.until((m) => m.type === "session" && value(m, "model") === "small")
    c.prompt("claude", "hi")
    await c.until((m) => m.type === "turn_end")
    let from = await s.mark("claude")
    c.clear()
    c.send({ type: "new_session" })
    const next = await started("claude")
    assert.deepEqual(["model", "effortLevel", "autopilot"].map((id) => value(next, id)), ["big", "high", "off"])
    assert.deepEqual(await s.given("claude", from), ["autopilot off", "effortLevel high"])
    // Another project has its own profile's.
    c.clear()
    c.send({ type: "set_cwd", path: s.at("two") })
    const { settings } = await started("kiro").then((m) => ({ settings: m }))
    assert.equal(value(settings, "model"), "small")
    assert.deepEqual(await s.given("kiro"), ["model small"])
    // The last connector does not matter, only the profile and what is picked.
    c.clear()
    c.send({ type: "new_session", connectorId: "claude" })
    await started("claude")
    c.clear()
    c.send({ type: "new_session" })
    await started("kiro")
    // Subsessions are not new sessions: they have the model they were asked for.
    from = await s.mark("kiro")
    c.prompt("kiro", "tango spawn kiro 'x'")
    await c.said(/got report done/)
    assert.deepEqual(await s.given("kiro", from), [])
  })

  test("an empty new session follows the profile's model, unless the user picked one", async (t) => {
    const s = await setup(t, { claude: [], state: [HOME] })
    const c = await s.open()
    const standard = (model) => c.change({ type: "update_profile", id: "home", changes: { standard: { connectorId: "claude", model } } })
    const model = (value) => (m) => m.type === "session" && m.options.some((o) => o.id === "model" && o.currentId === value)
    c.send({ type: "start" })
    await c.until(model("big"))
    c.clear()
    await standard("small")
    await c.until(model("small"))
    // Another change of the profile does not start it again.
    const starts = await s.starts("claude")
    await c.change({ type: "update_profile", id: "home", changes: { name: "Mine" } })
    await wait(200)
    assert.equal(await s.starts("claude"), starts)
    c.send({ type: "set_option", optionId: "autopilot", value: "off" })
    c.send({ type: "set_option", optionId: "model", value: "big" })
    await c.until(model("big"))
    await c.change({ type: "update_profile", id: "home", changes: { standard: { connectorId: "claude", model: "big", effort: "low" } } })
    // A prompt that comes first would keep the session too.
    await wait(300)
    c.prompt("claude", "which")
    await c.said(/echo: which .*model big, effort medium/)
    assert.equal(await s.starts("claude"), starts)
    await standard("small")
    // Nor does one with a conversation.
    c.clear()
    c.send({ type: "new_session" })
    await c.until(model("small"))
    c.prompt("claude", "hi")
    await c.until((m) => m.type === "turn_end")
    const from = await s.mark("claude")
    await standard("big")
    c.prompt("claude", "again")
    await c.said(/echo: again .*model small/)
    assert.deepEqual(await s.heard("claude", from), ["session/prompt again"])
  })

  test("a model that is not offered any more gives the default one of the same connector", async (t) => {
    const gone = { connectorId: "claude", model: "gone", effort: "low" }
    const list = { updatedAt: "2026-01-01", choices: ["big", "small"].map((id) => ({ id, name: id })) }
    const s = await setup(t, {
      state: [profile("home", ["claude"], { standard: gone, tasks: picks({ find: gone, fix: { connectorId: "claude", model: "small" } }) }), WORK], projects: { one: "home" },
      prepare: (at) => writeFile(at("models.json"), JSON.stringify({ agents: { claude: list } })),
    })
    const c = await s.open()
    c.send({ type: "start" })
    const session = await c.until((m) => m.type === "session")
    assert.equal(session.connectorId, "claude")
    assert.equal(session.options.find((o) => o.id === "model").currentId, "big")
    c.prompt("claude", "hi")
    await c.said(/echo: hi/)
    assert.deepEqual(await s.given("claude"), [])
    assert.equal(await s.starts("kiro"), 0)
    assert.ok(!c.messages().some((m) => m.type === "error"))
    const doc = await s.doc("home", /### find it/)
    assert.match(doc, /### find it\n\n- connector: `claude`\n(?!-)/)
    assert.match(doc, /### fix it\n\n- connector: `claude`\n- `--model small`/)
    // The choice stays, to show it as missing.
    assert.deepEqual((await s.stored()).profiles[0].standard, gone)
  })

  // The shape from before every profile had its own tasks, switch, rules and stars.

  test("a file in the old shape is upgraded once: each profile gets the tasks, the switch, the rules and the stars", async (t) => {
    const rules = { kinds: ["read"], mcp: { claude: ["jira"] } }
    const kiroTasks = [TASKS[0], { ...TASKS[1], pick: { connectorId: "kiro", model: "big" } }]
    const s = await setup(t, {
      settings: { favouriteModels: { claude: ["big"], kiro: [] }, favouriteAgents: { kiro: ["agent"] } },
      prepare: (at) =>
        writeFile(at("profiles.json"), oldFile(at, [HOME, { ...WORK, tasks: kiroTasks }], { one: "work" }, { subsessions: false, autoApprove: rules })),
    })
    const stored = await s.stored()
    const stars = { favouriteModels: { claude: ["big"] }, favouriteAgents: { kiro: ["agent"] } }
    assert.deepEqual(stored.profiles, [
      { ...HOME, subsessions: false, autoApprove: rules, ...stars },
      // The task without a model keeps none: it uses the profile's model for new sessions.
      { ...WORK, tasks: kiroTasks, subsessions: false, autoApprove: rules, ...stars },
    ])
    assert.deepEqual(Object.keys(stored), ["profiles", "projects"])
    assert.deepEqual(Object.values(stored.projects), ["work"])
    // The profiles are their own: a change in one is not in the other.
    const c = await s.open()
    assert.equal(c.messages()[0].profiles.profiles[0].subsessions, false)
    assert.equal(await c.change({ type: "update_profile", id: "work", changes: { autoApprove: { kinds: [], mcp: {} }, favouriteModels: { kiro: ["x"] } } }), "saved")
    const after = (await s.stored()).profiles
    assert.deepEqual([after[0].autoApprove, after[0].favouriteModels], [rules, { claude: ["big"] }])
    // It stays as it is after a restart, and its instructions are those of the profile.
    await s.restart()
    assert.deepEqual((await s.stored()).profiles, after)
    await s.doc("home", /### find it\n\n- connector: `claude`\n- `--model small`/)
  })

  test("a file in the old shape with one entry that cannot be read stays as it is", async (t) => {
    let text
    const s = await setup(t, {
      prepare: (at) => writeFile(at("profiles.json"), (text = oldFile(at, [HOME, { ...WORK, color: "beige" }], {}))),
    })
    const c = await s.open()
    c.prompt("claude", "secret")
    await c.error(/Could not read the profiles/)
    assert.equal(await readFile(s.at("profiles.json"), "utf8"), text)
    assert.deepEqual(await s.heard("claude"), [])
  })

  // Import.

  test("import_tasks copies tasks as new ones, with the model for new sessions when the model cannot be used, and numbers a name that is taken", async (t) => {
    const list = { updatedAt: "2026-01-01", choices: ["big", "small"].map((id) => ({ id, name: id })) }
    const pick = (connectorId, model) => ({ connectorId, ...(model ? { model } : {}) })
    const task = (id, name, to, more = {}) => ({ id, name, ...(to ? { pick: to } : {}), ...more })
    const source = profile("source", ["kiro"], {
      connectors: on("claude", "kiro"), standard: pick("kiro", "small"),
      tasks: [
        task("gone", "gone model", pick("kiro", "gone")),
        task("off", "off connector", pick("claude", "big")),
        task("good", "good", pick("kiro", "big"), { instructions: "Be brief" }),
        task("none", "no model"),
        task("same", "taken"),
      ],
    })
    const target = profile("target", ["kiro"], {
      connectors: on("kiro"), standard: { connectorId: "kiro", model: "big", effort: "low" }, tasks: [task("t1", "taken"), task("t2", "gone model")],
    })
    const s = await setup(t, { state: [source, target], prepare: (at) => writeFile(at("models.json"), JSON.stringify({ agents: { kiro: list } })) })
    const c = await s.open()
    const from = (...ids) => ids.map((taskId) => ({ profileId: "source", taskId }))
    assert.equal(await c.change({ type: "import_tasks", profileId: "target", from: from("gone", "off", "good", "none", "same") }), "saved")
    const { tasks } = (await s.stored()).profiles[1]
    const standard = { connectorId: "kiro", model: "big", effort: "low" }
    assert.deepEqual(
      tasks.slice(2).map(({ id, ...rest }) => rest),
      [
        { name: "gone model (2)", pick: standard },
        { name: "off connector", pick: standard },
        { name: "good", instructions: "Be brief", pick: pick("kiro", "big") },
        // No model of its own in the source: the model for new sessions there.
        { name: "no model", pick: pick("kiro", "small") },
        { name: "taken (2)", pick: pick("kiro", "small") },
      ]
    )
    const ids = tasks.map((entry) => entry.id)
    assert.equal(new Set(ids).size, 7)
    assert.ok(tasks.slice(2).every((entry) => !["gone", "off", "good", "none", "same"].includes(entry.id)))
    // The source is as it was, and the copy is its own.
    assert.deepEqual((await s.stored()).profiles[0], source)
    await c.change({ type: "update_task", profileId: "target", id: ids[4], changes: { name: "changed" } })
    assert.equal((await s.stored()).profiles[0].tasks[2].name, "good")
    // The next free number.
    assert.equal(await c.change({ type: "import_tasks", profileId: "target", from: from("same", "same") }), "saved")
    assert.deepEqual((await s.stored()).profiles[1].tasks.slice(-2).map((entry) => entry.name), ["taken (3)", "taken (4)"])
    await s.doc("target", /### taken \(3\)\n\n- connector: `kiro`\n- `--model small`/)
  })

  test("import_tasks refuses what it cannot find, and a task that is no list", async (t) => {
    const s = await setup(t, { state: [HOME, WORK] })
    const c = await s.open()
    const change = (message) => c.change({ type: "import_tasks", profileId: "work", ...message })
    assert.match(await change({ from: [{ profileId: "home", taskId: "nothing" }] }), /task no longer exists/)
    assert.match(await change({ from: [{ profileId: "nobody", taskId: "find" }] }), /profile no longer exists/)
    assert.match(await c.change({ type: "import_tasks", profileId: "nobody", from: [{ profileId: "home", taskId: "find" }] }), /profile no longer exists/)
    for (const from of [[], "find", undefined, [null]]) assert.match(await change({ from }), /Expected from|no longer exists/)
    assert.deepEqual((await s.stored()).profiles[1], WORK)
  })
})
