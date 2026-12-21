import type { ChatEntry, ToolCallInfo } from "@/lib/agent"
import { AUTO_ANSWER } from "@/lib/auto-approve"

export type ToolEntry = Extract<ChatEntry, { role: "tool" }>
/** What a group holds: tool calls, and the thoughts next to them. */
export type GroupEntry = ToolEntry | Extract<ChatEntry, { role: "thought" }>

/** What a conversation shows: one entry, or a run of tool calls as one collapsed row. */
export type ShownItem = { type: "entry"; index: number } | { type: "tools"; indices: number[] }

/** Waits for the user's permission answer: shown on its own, never hidden in a group. */
function asksNow(entry: ChatEntry) {
  return entry.role === "tool" && entry.permission !== null && entry.permission.answer === null
}

/**
 * Groups a run of tool calls and the thoughts next to them (before, between and after) into one
 * item, once it holds a tool call and at least one more entry; everything else stays an entry of
 * its own. A run of thoughts without a tool call is no group. Indices are those of `entries`.
 */
export function groupToolCalls(entries: ChatEntry[]): ShownItem[] {
  const items: ShownItem[] = []
  let run: number[] = []
  let calls = 0
  const flush = () => {
    if (calls >= 1 && run.length >= 2) items.push({ type: "tools", indices: run })
    else for (const index of run) items.push({ type: "entry", index })
    run = []
    calls = 0
  }
  entries.forEach((entry, index) => {
    if (entry.role === "tool" && !asksNow(entry)) {
      run.push(index)
      calls++
      return
    }
    if (entry.role === "thought") {
      run.push(index)
      return
    }
    flush()
    items.push({ type: "entry", index })
  })
  flush()
  return items
}

/** Finished with an error: failed, or a command with a non-zero exit code (tool-call-entry.tsx). */
export function callFailed(call: ToolCallInfo) {
  const finished = call.status === "completed" || call.status === "failed"
  return call.status === "failed" || (finished && call.exitCode !== null && call.exitCode !== 0)
}

export function callRunning(call: ToolCallInfo) {
  return call.status === "pending" || call.status === "in_progress"
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/**
 * What a group of tool calls did, by kind: "5 edits, 7 commands, 2 searches". Kinds with no call
 * are left out, thoughts are not counted.
 */
export function countCalls(calls: ToolCallInfo[]) {
  const counts = { edit: 0, execute: 0, search: 0, read: 0, fetch: 0, other: 0 }
  for (const { kind } of calls) {
    if (kind === "edit" || kind === "delete" || kind === "move") counts.edit++
    else if (kind === "execute") counts.execute++
    else if (kind === "search") counts.search++
    else if (kind === "read") counts.read++
    else if (kind === "fetch") counts.fetch++
    else counts.other++
  }
  return [
    counts.edit && plural(counts.edit, "edit", "edits"),
    counts.execute && plural(counts.execute, "command", "commands"),
    counts.search && plural(counts.search, "search", "searches"),
    counts.read && plural(counts.read, "read", "reads"),
    counts.fetch && plural(counts.fetch, "fetch", "fetches"),
    counts.other && plural(counts.other, "other call", "other calls"),
  ]
    .filter(Boolean)
    .join(", ")
}

/** "8s", "45s", "1m 04s", "12m 30s", "1h 02m". */
export function formatDuration(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  const pad = (n: number) => String(n).padStart(2, "0")
  if (seconds < 60) return `${seconds}s`
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${pad(seconds % 60)}s`
  return `${Math.floor(seconds / 3600)}h ${pad(Math.floor((seconds % 3600) / 60))}m`
}

/** A step shows its time only once it took this long (while it runs, it always does). */
export const SLOW_STEP_MS = 5000
/** A running step is named in the group's summary line after this long. */
export const STUCK_STEP_MS = 30000

/** How long a call took (ms): null while it runs, or without times (a replayed history). */
export function callDuration(entry: ToolEntry) {
  return entry.started !== null && entry.ended !== null ? entry.ended - entry.started : null
}

/**
 * The group's total time (ms): from its first call (or thought) starting to its last one ending,
 * or to `now` while it goes on. Wall-clock time, not the sum of the steps. Null without times.
 */
export function groupDuration(entries: GroupEntry[], live: boolean, now: number) {
  let start: number | null = null
  let end: number | null = null
  for (const entry of entries) {
    const from = entry.started
    const to = entry.role === "tool" ? (entry.ended ?? entry.started) : entry.updated
    if (from !== null && (start === null || from < start)) start = from
    if (to !== null && (end === null || to > end)) end = to
  }
  if (start === null) return null
  return Math.max(0, (live ? now : (end ?? start)) - start)
}

/** The word in front of a step: what kind of tool it is. */
export function kindLabel(call: ToolCallInfo) {
  switch (call.kind) {
    case "execute":
      return "Shell"
    case "edit":
      return "Edit"
    case "delete":
      return "Delete"
    case "move":
      return "Move"
    case "read":
      return "Read"
    case "search":
      return "Search"
    case "fetch":
      return "Fetch"
    case "think":
      return "Think"
    default:
      return call.tool ?? "Tool"
  }
}

/** A step of the expanded list: one call, or consecutive edits of one file as one row. */
export type Row = { type: "call"; entry: ToolEntry } | { type: "edits"; path: string; entries: ToolEntry[] }

/** The file an edit changes. */
const editedPath = (call: ToolCallInfo) => (call.kind === "edit" ? (call.diffs[0]?.path ?? call.path) : null)

/**
 * The rows of the expanded group: its tool calls in order (thoughts are not rows), consecutive
 * edits of the same file merged into one row.
 */
export function buildRows(entries: GroupEntry[]): Row[] {
  const rows: Row[] = []
  for (const entry of entries) {
    if (entry.role !== "tool") continue
    const path = editedPath(entry.call)
    const last = rows.at(-1)
    if (path && last?.type === "edits" && last.path === path) last.entries.push(entry)
    else if (path && last?.type === "call" && editedPath(last.entry.call) === path) {
      rows[rows.length - 1] = { type: "edits", path, entries: [last.entry, entry] }
    } else rows.push({ type: "call", entry })
  }
  return rows
}

/** "Approved" or "Denied" when the user answered a call's permission request (not an automatic answer). */
export function userAnswer(permission: ToolEntry["permission"]): "approved" | "denied" | null {
  if (!permission || permission.answer === null || permission.answer === AUTO_ANSWER || permission.answer === "withdrawn") {
    return null
  }
  const option = permission.request.options.find((o) => o.name === permission.answer)
  return option?.kind.startsWith("reject") ? "denied" : "approved"
}

/** A call's line in a few words: the agent's description of a command, else its title. */
export function callLabel(call: ToolCallInfo) {
  return (call.command !== null && call.description) || call.title
}
