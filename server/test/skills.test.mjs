import assert from "node:assert/strict"
import { lstat, mkdir, mkdtemp, readFile, readlink, realpath, rm, symlink, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { afterEach, beforeEach, describe, test } from "node:test"
import { SkillStore, hiddenSkillsEnv, skillDescription } from "../dist/skills.js"

const skill = async (dir, description = "Does things.") => {
  await mkdir(path.join(dir, "references"), { recursive: true })
  await writeFile(path.join(dir, "SKILL.md"), `---\nname: x\ndescription: ${description}\n---\nText\n`)
  await writeFile(path.join(dir, "references", "a.txt"), "a")
}
const isLink = (file) => lstat(file).then((s) => s.isSymbolicLink(), () => false)
const gone = (file) => lstat(file).then(() => false, () => true)

describe("skills", () => {
  let home, library, store, changes, discarded
  const at = (...parts) => path.join(home, ...parts)
  const stateOf = async (name) => (await store.list()).find((s) => s.name === name)?.connectors

  beforeEach(async () => {
    home = await realpath(await mkdtemp(path.join(os.tmpdir(), "tango-skills-")))
    library = at("library")
    discarded = []
    const connectors = [
      { id: "claude", name: "Claude", skills: { dir: "~/.claude/skills" } },
      { id: "kiro", name: "Kiro", skills: { dir: "~/.kiro/skills" } },
      { id: "opencode", name: "OpenCode", skills: { dir: "~/.opencode/skills", alsoReads: ["~/.claude/skills"] } },
      { id: "plain", name: "Plain" },
    ]
    store = new SkillStore(async () => library, connectors, home, async (folder) => {
      discarded.push(folder)
      await rm(folder, { recursive: true })
    })
    changes = []
    store.subscribe((ids) => changes.push(ids.sort()))
  })
  afterEach(() => rm(home, { recursive: true, force: true }))

  test("imports a copy and switches it by a link, telling who changed", async () => {
    await skill(at("src", "one"))
    await store.import(at("src", "one"))
    assert.deepEqual(changes, [])
    await store.set("one", "claude", true)
    assert.equal(await readlink(at(".claude", "skills", "one")), path.join(library, "one"))
    assert.equal(await readFile(at(".claude", "skills", "one", "references", "a.txt"), "utf8"), "a")
    const [listed] = await store.list()
    assert.equal(listed.description, "Does things.")
    assert.equal(listed.inLibrary, true)
    assert.deepEqual(listed.connectors, {
      claude: { state: "on" },
      kiro: { state: "off" },
      opencode: { state: "via", folder: "~/.claude/skills" },
    })
    // OpenCode reads Claude Code's folder, so it changed too.
    assert.deepEqual(changes, [["claude", "opencode"]])
    await store.set("one", "claude", false)
    assert.ok(await gone(at(".claude", "skills", "one")))
    assert.ok(!(await gone(path.join(library, "one", "SKILL.md"))))
  })

  test("leaves a connector's own skill alone", async () => {
    await skill(at("src", "one"))
    await store.import(at("src", "one"))
    await skill(at(".kiro", "skills", "one"), "Mine")
    assert.deepEqual((await stateOf("one")).kiro, { state: "own" })
    await assert.rejects(store.set("one", "kiro", true), /of its own/)
    await assert.rejects(store.set("one", "kiro", false), /left alone/)
    assert.ok(!(await isLink(at(".kiro", "skills", "one"))))
  })

  test("refuses a second skill of a name, and a folder without SKILL.md", async () => {
    await skill(at("src", "one"))
    await store.import(at("src", "one"))
    await assert.rejects(store.import(at("src", "one")), /already/)
    await mkdir(at("src", "empty"))
    await assert.rejects(store.import(at("src", "empty")), /no SKILL.md/)
    await assert.rejects(store.set("../one", "claude", true), /Not a skill name/)
  })

  test("moves a real folder into the library and repoints other links to it", async () => {
    await skill(at(".kiro", "skills", "one"))
    await mkdir(at(".claude", "skills"), { recursive: true })
    await symlink(at(".kiro", "skills", "one"), at(".claude", "skills", "one"))
    await store.adopt("one", "kiro")
    assert.equal(await readlink(at(".kiro", "skills", "one")), path.join(library, "one"))
    assert.equal(await readlink(at(".claude", "skills", "one")), path.join(library, "one"))
    assert.ok(!(await isLink(path.join(library, "one"))))
    assert.equal((await stateOf("one")).claude.state, "on")
  })

  test("adopting a link keeps its folder where it is, also when deleted", async () => {
    await skill(at("repo", "one"))
    await mkdir(at(".kiro", "skills"), { recursive: true })
    await symlink(at("repo", "one"), at(".kiro", "skills", "one"))
    await store.adopt("one", "kiro")
    assert.equal(await readlink(path.join(library, "one")), at("repo", "one"))
    assert.equal((await stateOf("one")).kiro.state, "on")
    await store.delete("one")
    assert.deepEqual(discarded, [])
    assert.ok(await gone(at(".kiro", "skills", "one")))
    assert.ok(!(await gone(at("repo", "one", "SKILL.md"))))
  })

  test("deleting a library folder removes its links and discards it", async () => {
    await skill(at("src", "one"))
    await store.import(at("src", "one"))
    await store.set("one", "kiro", true)
    await store.delete("one")
    assert.deepEqual(discarded, [path.join(library, "one")])
    assert.ok(await gone(at(".kiro", "skills", "one")))
    assert.deepEqual(await store.list(), [])
  })

  test("denies another agent's skills to a connector that would read them, unless it has them", async () => {
    const connectors = [
      { id: "claude", name: "Claude", skills: { dir: "~/.claude/skills" } },
      { id: "opencode", name: "OpenCode", skills: { dir: "~/.opencode/skills", hides: ["~/.claude/skills"] } },
    ]
    const own = new SkillStore(async () => library, connectors, home)
    const told = []
    own.subscribe((ids) => told.push(ids.sort()))
    await skill(at("src", "one"))
    await own.import(at("src", "one"))
    await own.set("one", "claude", true)
    assert.deepEqual((await own.list())[0].connectors.opencode, { state: "off" })
    // Off for OpenCode, but its process has to be told to deny it.
    assert.deepEqual(told, [["claude", "opencode"]])
    const denied = () => hiddenSkillsEnv(connectors[1].skills, { OPENCODE_CONFIG_CONTENT: '{"theme":"x"}' }, home)
    // By the name in its front matter.
    assert.deepEqual(JSON.parse(denied().OPENCODE_CONFIG_CONTENT), { theme: "x", permission: { skill: { x: "deny" } } })
    await own.set("one", "opencode", true)
    assert.deepEqual((await own.list())[0].connectors.opencode, { state: "on" })
    assert.deepEqual(denied(), {})
  })

  test("reads descriptions", () => {
    assert.equal(skillDescription('---\ndescription: "Quoted: yes"\n---\n'), "Quoted: yes")
    assert.equal(skillDescription("---\ndescription: >\n  Two\n  lines\nname: x\n---\n"), "Two lines")
    assert.equal(skillDescription("No front matter"), "")
  })
})
