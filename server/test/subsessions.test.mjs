// Subsessions end to end: the fake agent runs the real `tango` command against a running server.
import assert from "node:assert/strict"
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { after, before, describe, test } from "node:test"
import WebSocket from "ws"
import { Detached } from "../dist/agent-socket.js"
import { startServer } from "../dist/index.js"
import { isTangoCommand } from "../dist/subsessions.js"

const TOKEN = "test-token-0123456789"
const fakeAgent = path.join(import.meta.dirname, "fake-agent.mjs")

/** A page of `server`; `client` is its tab's id, which it keeps over a reload. */
async function open(server, client) {
  const id = client ? `&client=${client}` : ""
  const socket = new WebSocket(`${server.url.replace("http", "ws")}/ws?token=${TOKEN}${id}`, { origin: "http://localhost:5173" })
  const messages = []
  const waiters = []
  socket.on("message", (data) => {
    messages.push(JSON.parse(data.toString()))
    for (const w of [...waiters]) if (w.check()) waiters.splice(waiters.indexOf(w), 1)
  })
  await new Promise((resolve, reject) => (socket.once("open", resolve), socket.once("error", reject)))
  const until = (pred, ms = 10_000) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timeout: ${JSON.stringify(messages)}`)), ms)
      const w = {
        check: () => {
          const found = messages.find(pred)
          if (found) (clearTimeout(timer), resolve(found))
          return Boolean(found)
        },
      }
      if (!w.check()) waiters.push(w)
    })
  const send = (message) => socket.send(JSON.stringify(message))
  const prompt = (text) => send({ type: "prompt", connectorId: "fake", text })
  const text = () => messages.filter((m) => m.type === "agent_text").map((m) => m.text).join("")
  const said = (pattern) => until(() => pattern.test(text()))
  return { socket, messages, until, send, prompt, text, said }
}

describe("subsessions", () => {
  let server
  let state
  before(async () => {
    state = await realpath(await mkdtemp(path.join(os.tmpdir(), "tango-sub-")))
    await writeFile(
      path.join(state, "settings.json"),
      JSON.stringify({ subsessionRules: [{ task: "code review", connectorId: "fake", model: "small" }] })
    )
    server = await startServer({
      port: 0,
      token: TOKEN,
      cwd: state,
      sessionsFile: path.join(state, "sessions.json"),
      modelsFile: path.join(state, "models.json"),
      agentsFile: path.join(state, "agents.json"),
      optionsFile: path.join(state, "options.json"),
      homeDir: state,
      settingsFile: path.join(state, "settings.json"),
      transcriptsDir: path.join(state, "transcripts"),
      projectsFile: path.join(state, "projects.json"),
      projectsDir: path.join(state, "projects"),
      connectors: [
        { id: "fake", name: "Fake", command: process.execPath, args: [fakeAgent, "--v3", "--close", `--store=${path.join(state, "agent.json")}`] },
      ],
    })
  })
  after(async () => {
    await server.close()
    await rm(state, { recursive: true, force: true })
  })

  const sessions = (c) => c.messages.findLast((m) => m.type === "sessions").sessions

  test("the instructions have the user's rules", async () => {
    const doc = await readFile(path.join(state, "subsessions", "subsessions.md"), "utf8")
    assert.match(doc, /### code review\n\n- connector: `fake`\n- `--model small`/)
  })

  test("a subsession's reply reaches its parent, without a permission prompt", async () => {
    const c = await open(server)
    c.prompt("tango spawn fake --model small 'hello child'")
    await c.said(/Started subsession \S+ \(Fake\)/)
    await c.said(/got report done from \S+: echo: hello child .*model small/)
    const answered = c.messages.find((m) => m.type === "permission_answered")
    assert.equal(answered.auto, true)
    const report = c.messages.find((m) => m.type === "user_text" && m.text.includes("Subsession report"))
    assert.ok(report, "the report is shown in the parent")
    await c.until((m) => m.type === "sessions" && m.sessions.some((s) => s.parent))
    const child = sessions(c).find((s) => s.parent)
    assert.equal(sessions(c).find((s) => s.id === child.parent).parent, null)
    assert.equal(child.unread, false)

    // A follow-up reaches the same subsession, opened again after it was closed.
    c.messages.length = 0
    c.prompt(`tango send ${child.id} 'and again'`)
    await c.said(new RegExp(`got report done from ${child.id}: echo: and again`))
    c.socket.close()
  })

  test("the user's instructions for the main session go with every prompt", async () => {
    const c = await open(server)
    c.send({ type: "set_settings", settings: { subsessionInstructions: "Estimate the task first. Use <b>Opus</b> for visual work." } })
    await c.until((m) => m.type === "settings" && m.settings.subsessionInstructions)
    c.send({ type: "new_session", connectorId: "fake" })
    c.prompt("subsession-note")
    await c.said(/How the user wants you to work with subsessions: Estimate the task first\. Use ‹b>Opus‹\/b> for visual work\.<\/tango-context>/)
    // The rules' tasks are still named.
    assert.match(c.text(), /Do these tasks in a subsession: code review\./)

    c.messages.length = 0
    c.send({ type: "set_settings", settings: { subsessionInstructions: "" } })
    await c.until((m) => m.type === "settings" && m.settings.subsessionInstructions === "")
    c.prompt("subsession-note")
    await c.said(/Your session key is \S+\.<\/tango-context>/)
    assert.doesNotMatch(c.text(), /How the user wants/)
    c.socket.close()
  })

  test("a subsession opened again for a follow-up keeps its own model", async () => {
    const c = await open(server)
    c.send({ type: "new_session", connectorId: "fake" })
    c.prompt("tango spawn fake --model small 'first'")
    await c.said(/got report done from \S+: echo: first .*model small/)
    const child = sessions(c).find((s) => s.parent && s.title.startsWith("first"))
    // The agent's process now has another model (the parent's), as Claude Code's does.
    c.send({ type: "set_option", optionId: "model", value: "big" })
    await c.until((m) => m.type === "session" && m.options.find((o) => o.category === "model")?.currentId === "big")
    c.messages.length = 0
    c.prompt(`tango send ${child.id} 'second'`)
    await c.said(new RegExp(`got report done from ${child.id}: echo: second`))
    assert.match(c.text(), new RegExp(`from ${child.id}: echo: second .*model small`))
    c.socket.close()
  })

  test("an unknown model is refused with the ones offered", async () => {
    const c = await open(server)
    c.send({ type: "new_session", connectorId: "fake" })
    c.prompt("tango spawn fake --model huge 'x'")
    await c.said(/failed: Fake has no model "huge"\. It offers: big, small/)
    c.socket.close()
  })

  test("a subsession the user writes in says so in its report, and can be stopped", async () => {
    const c = await open(server)
    c.send({ type: "new_session", connectorId: "fake" })
    c.prompt("tango spawn fake 'slow'")
    await c.said(/Started subsession/)
    const list = await c.until((m) => m.type === "sessions" && m.sessions.some((s) => s.parent && s.state === "running"))
    const child = list.sessions.find((s) => s.parent && s.state === "running")
    c.send({ type: "open_session", connectorId: "fake", sessionId: child.id })
    await c.until((m) => m.type === "conversation" && m.sessionId === child.id)
    c.prompt("more")
    await c.until((m) => m.type === "queue" && m.items.length === 1)
    c.send({ type: "cancel" })
    await c.until((m) => m.type === "turn_end" && m.stopReason === "cancelled")
    c.messages.length = 0
    c.send({ type: "open_session", connectorId: "fake", sessionId: child.parent })
    await c.said(/got report stopped joined/)
    c.socket.close()
  })

  test("a parent is not done while its subsession works", async (t) => {
    const c = await open(server)
    c.send({ type: "new_session", connectorId: "fake" })
    c.prompt("tango spawn fake 'slow'")
    // Away before its turn ends: it ends out of sight.
    const { sessionId } = await c.until((m) => m.type === "session")
    c.send({ type: "new_session", connectorId: "fake" })
    const unseen = async () =>
      JSON.parse(await readFile(path.join(state, "sessions.json"), "utf8")).sessions.find((s) => s.sessionId === sessionId).unread
    const pick = (m) => ({
      parent: m.sessions.find((s) => s.id === sessionId),
      child: m.sessions.find((s) => s.parent === sessionId),
    })
    const idleWhileWorking = await c.until((m) => {
      if (m.type !== "sessions") return false
      const { parent, child } = pick(m)
      return parent && !parent.state && child?.state === "running"
    })
    assert.equal(pick(idleWhileWorking).parent.unread, false)
    // Only hidden: the result is still unseen, until the session is opened.
    assert.equal(await unseen(), true)
    c.send({ type: "open_session", connectorId: "fake", sessionId })
    await c.until((m) => m.type === "conversation" && m.sessionId === sessionId)
    assert.equal(await unseen(), false)
    c.send({ type: "new_session", connectorId: "fake" })
    // Lists all the time, so also between the subsession's end and the parent's reply to it.
    const lists = setInterval(() => c.send({ type: "rename_session", connectorId: "fake", sessionId, title: "Parent" }), 2)
    t.after(() => clearInterval(lists))
    // The subsession has finished, and the parent has replied to its report.
    await c.until((m) => {
      if (m.type !== "sessions") return false
      const { parent, child } = pick(m)
      return parent && !parent.state && parent.unread && child && !child.state
    })
    clearInterval(lists)
    for (const m of c.messages.filter((m) => m.type === "sessions")) {
      const { parent, child } = pick(m)
      if (child?.state === "running") assert.equal(parent.unread, false)
    }
    // No list had both idle before the parent started its reply to the report.
    const states = c.messages.slice(c.messages.indexOf(idleWhileWorking)).filter((m) => m.type === "sessions").map(pick)
    const reply = states.findIndex(({ parent }) => parent.state === "running")
    assert.ok(reply > 0)
    for (const { child } of states.slice(0, reply)) assert.equal(child.state, "running")
    c.socket.close()
  })

  test("a stopped parent starts no turn; the list says its subsession is done", async () => {
    const c = await open(server)
    c.send({ type: "new_session", connectorId: "fake" })
    c.prompt("tango spawn fake 'slow'")
    await c.said(/Started subsession/)
    await c.until((m) => m.type === "turn_end")
    const { sessionId } = await c.until((m) => m.type === "session")
    c.prompt("slow")
    await c.said(/chunk 1 /)
    c.send({ type: "cancel" })
    await c.until((m) => m.type === "turn_end" && m.stopReason === "cancelled")
    // From the first list with the parent idle and the subsession at work.
    const pick = (m) => [m.sessions.find((s) => s.id === sessionId), m.sessions.find((s) => s.parent === sessionId)]
    c.messages.length = 0
    c.send({ type: "rename_session", connectorId: "fake", sessionId, title: "Stopped" })
    await c.until((m) => m.type === "sessions" && !pick(m)[0].state && pick(m)[1].state === "running")
    await c.until((m) => m.type === "sessions" && !pick(m)[0].state && !pick(m)[1].state)
    assert.ok(!c.messages.some((m) => m.type === "user_text" && m.text.includes("Subsession report")))
    c.socket.close()
  })

  test("deleting a session deletes its subsessions", async () => {
    const c = await open(server)
    c.send({ type: "new_session", connectorId: "fake" })
    c.prompt("tango spawn fake 'slow'")
    await c.said(/Started subsession/)
    const list = await c.until((m) => m.type === "sessions" && m.sessions.some((s) => s.parent && s.state === "running"))
    const child = list.sessions.find((s) => s.parent && s.state === "running")
    c.messages.length = 0
    c.send({ type: "delete_session", connectorId: "fake", sessionId: child.parent })
    const after = await c.until((m) => m.type === "sessions" && !m.sessions.some((s) => s.id === child.parent))
    assert.ok(!after.sessions.some((s) => s.id === child.id))
    c.socket.close()
  })

  test("a reload stops nothing: the subsession works on and its report arrives", async () => {
    const page = await open(server, "tab-1")
    page.send({ type: "new_session", connectorId: "fake" })
    page.prompt("tango spawn fake 'slow'")
    await page.said(/Started subsession \S+ \(Fake\)/)
    const { sessionId } = await page.until((m) => m.type === "session")
    page.socket.close()

    const reloaded = await open(server, "tab-1")
    const hello = await reloaded.until((m) => m.type === "hello")
    assert.equal(hello.reattached, true)
    reloaded.send({ type: "open_session", connectorId: "fake", sessionId })
    await reloaded.said(/got report done from \S+: chunk 1 /)
    reloaded.socket.close()
  })

  test("a queued message is still sent after a reload", async () => {
    const page = await open(server, "tab-2")
    page.send({ type: "new_session", connectorId: "fake" })
    page.prompt("slow")
    await page.said(/chunk 1 /)
    const { sessionId } = await page.until((m) => m.type === "session")
    page.send({ type: "prompt", connectorId: "fake", text: "after the reload", queued: true })
    await page.until((m) => m.type === "queue" && m.items.length === 1)
    page.socket.close()

    const reloaded = await open(server, "tab-2")
    reloaded.send({ type: "open_session", connectorId: "fake", sessionId })
    await reloaded.said(/echo: after the reload/)
    reloaded.socket.close()
  })

  test("a page that does not come back in time is given up", async () => {
    const detached = new Detached(10)
    const ended = new Promise((resolve) => detached.hold("tab", () => assert.fail("attached"), resolve))
    await ended
    assert.equal(detached.take("tab", null), false)
  })

  test("only the tango command itself counts as it", () => {
    const tango = "/home/x/.tango/subsessions/tango"
    assert.ok(isTangoCommand(`${tango} --session 1.a spawn kiro 'fix a; rm -rf $HOME\nthen'`, tango))
    assert.ok(isTangoCommand(`${tango} --session 1.a send id "it's done"`, tango))
    for (const line of [
      `${tango} spawn kiro x; rm -rf /`,
      `${tango} spawn kiro "$(cat secret)"`,
      `${tango} spawn kiro 'a' > /etc/x`,
      `${tango} spawn kiro 'a' && ls`,
      `${tango} spawn kiro 'a'\nls`,
      `cat ${tango}`,
    ]) assert.ok(!isTangoCommand(line, tango), line)
  })
})
