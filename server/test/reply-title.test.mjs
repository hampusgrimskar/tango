import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { behaviourNote, choicesNote, titleNote } from "../dist/agent-socket.js"
import { titleFromReply } from "../dist/reply-title.js"

const block = (body, fence = "```") => `${fence}title\n${body}\n${fence}`

describe("titleFromReply", () => {
  test("is the line of a title block, without quotes", () => {
    assert.equal(titleFromReply(`Done.\n\n${block("Fix the cache")}`), "Fix the cache")
    assert.equal(titleFromReply(block('"Fix the cache"')), "Fix the cache")
    assert.equal(titleFromReply(block("Fix   the\tcache ", "~~~")), "Fix the cache")
  })

  test("the last block counts; only its first line", () => {
    assert.equal(titleFromReply(`${block("One")}\ntext\n${block("\nTwo\nignored")}`), "Two")
  })

  test("is cut at 80 characters", () => {
    assert.equal(titleFromReply(block("x".repeat(200))).length, 80)
  })

  test("no block, an empty block, an unfinished one or another kind of block is no title", () => {
    for (const reply of [
      "A reply about a title.",
      block("   "),
      "```title\nUnfinished",
      "```ts\nconst title = 1\n```",
      "text ```title\nIn a line\n```",
    ]) {
      assert.equal(titleFromReply(reply), null, reply)
    }
  })
})

describe("choicesNote", () => {
  test("behaviourNote asks for a description of shell commands", () => {
    assert.match(behaviourNote, /\n- Always fill in the `description` input of your shell tool/)
    assert.doesNotMatch(choicesNote(), /`description` input of your shell tool/)
  })

  test("behaviourNote tells the agent that mermaid and html blocks are drawn", () => {
    assert.match(behaviourNote, /\n- A ```mermaid or ```html block in your reply is drawn for the user\./)
    assert.doesNotMatch(choicesNote(), /mermaid/)
  })

  test("behaviourNote asks for links to pull and merge requests", () => {
    assert.match(behaviourNote, /\n- When you name a pull request or merge request, write a Markdown link/)
    assert.doesNotMatch(choicesNote(), /merge request/)
  })

  test("leaves the writing rules to behaviourNote", () => {
    assert.doesNotMatch(choicesNote(), /Write every reply following these rules/)
    assert.match(behaviourNote, /\nWrite every reply following these rules:\n- No trailing "-ing" phrases/)
    assert.match(behaviourNote, /\n- No em dashes, en dashes/)
    assert.ok(behaviourNote.endsWith("Spell out arrows and abbreviations.</tango-context>\n\n"))
  })

  test("no longer carries the title instructions", () => {
    assert.doesNotMatch(choicesNote(), /title/)
  })
})

describe("titleNote", () => {
  test("requires a title block while the session has no title", () => {
    for (const title of [undefined, null, "", "<tango-context>The user reads…</tango-context>"]) {
      const note = titleNote(title)
      assert.match(note, /^\n\n<tango-context>This conversation has no name yet\./)
      assert.match(note, /End your reply with a ```title block/)
    }
  })

  test("names the current title and allows a new one when the conversation has moved on", () => {
    const note = titleNote('Fix "the" cache\nnow $& end')
    assert.match(note, /This conversation is named "Fix 'the' cache now \$& end"\./)
    assert.match(note, /no longer describes it/)
    assert.doesNotMatch(note, /no name yet/)
  })
})
