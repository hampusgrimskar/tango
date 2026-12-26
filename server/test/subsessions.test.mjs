// Subsessions end to end: the fake agent runs the real `tango` command against a running server.
import assert from "node:assert/strict"
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { after, before, describe, test } from "node:test"
import WebSocket from "ws"
import { startServer } from "../dist/index.js"
import { isTangoCommand } from "../dist/subsessions.js"

const TOKEN = "test-token-0123456789"
const fakeAgent = path.join(import.meta.dirname, "fake-agent.mjs")

async function open(server) {
  const socket = new WebSocket(`${server.url.replace("http", "ws")}/ws?token=${TOKEN}`, { origin: "http://localhost:5173" })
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
