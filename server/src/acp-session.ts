import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { Readable, Writable } from "node:stream"
// The unstable entry point: its schema knows `cursor_update` (session cursors, used to fork at a
// turn), which the stable one rejects. Everything else is the same.
import * as acp from "@agentclientprotocol/sdk/unstable"
import type { Connector } from "./connectors.js"
import { hiddenSkillsEnv } from "./skills.js"
import { proposeChange, type Proposal } from "./proposal.js"
import { mcpServerOf, summarizeToolCall, type ToolCallInfo } from "./tool-calls.js"

/** One value of a config option. */
export interface Choice {
  id: string
  name: string
  description?: string
}

/** An image attached to a message (base64). */
export interface Image {
  mimeType: string
  data: string
}

/** One step of the agent's plan (its task list). */
export interface PlanStep {
  content: string
  status: "pending" | "in_progress" | "completed"
}

export type Usage = {
  /** How full the context window is, 0–100. */
  percent: number
  /** The same in tokens; Kiro reports only the percentage. */
  used: number | null
  size: number | null
  cost: { amount: number; currency: string } | null
  /** The model the usage belongs to, if told (Claude Code). */
  model?: string | null
  /** What fills the context window, if told (Kiro): e.g. "Tools", 5,000 tokens, 2.5%. */
  parts?: Array<{ name: string; tokens: number | null; percent: number }> | null
}

/** One limit of the account's plan, e.g. Claude's "5-hour limit" (ACP `quota/status`). */
export type QuotaMeter = {
  label: string
  /** 0–100, if known. */
  usedPercent: number | null
  /** ISO 8601 time it resets, if known. */
  resetsAt: string | null
  /** "ok", "warning" or "exceeded", if told. */
  status: string | null
}

/** A group of limits, e.g. "Plan usage" or "Extra usage". */
export type QuotaPool = { label: string; state: string; meters: QuotaMeter[] }

// Unstable ACP methods (not in the SDK's stable surface yet): the account's plan limits, asked
// for and pushed. Claude Code's adapter offers them (`agentCapabilities.quota`).
const QUOTA_STATUS = "quota/status"
const QUOTA_STATUS_UPDATE = "quota/status_update"

/** The plan's limits from a `quota/status` answer or `quota/status_update`. */
function readQuota(value: unknown): QuotaPool[] {
  const pools = (value as { pools?: unknown } | null)?.pools
  if (!Array.isArray(pools)) return []
  const text = (v: unknown) => (typeof v === "string" ? v : null)
  return pools.map((pool) => ({
    label: text(pool?.label) ?? "Usage",
    state: text(pool?.state) ?? "available",
    meters: (Array.isArray(pool?.meters) ? pool.meters : []).map((meter: Record<string, unknown>) => ({
      label: text(meter?.label) ?? "Limit",
      usedPercent: typeof meter?.usedPercent === "number" ? meter.usedPercent : null,
      resetsAt: text(meter?.resetsAt),
      status: text(meter?.status),
    })),
  }))
}

/** A slash command the agent offers (`available_commands_update`). */
export interface Command {
  name: string
  description: string
  /** What to type after it, if it takes input. */
  hint: string | null
}

/** A setting of the session the user can pick a value for (shown as one picker). */
export interface ConfigOption {
  id: string
  /** The agent's own label, e.g. "Mode", "Model", "Fast mode". */
  name: string
  description?: string
  /** ACP category: "mode", "model", "thought_level", ... or null (e.g. Claude Code's "agent"). */
  category: string | null
  choices: Choice[]
  currentId: string | null
}

/**
 * What the session offers and what is selected, in the agent's order. An option without
 * choices is left out.
 *
 * Two ways agents report these, both handled:
 * - Standard ACP config options (Kiro CLI V3, Claude Code): every `select` option in
 *   `configOptions`, changed with `session/set_config_option`.
 * - Older (Kiro CLI V2): `modes` (`session/set_mode`), unstable `models` (`session/set_model`)
 *   and Kiro's `_kiro.dev/metadata` + `/effort` for effort, shown as the options "mode"
 *   (named "Agent"), "model" and "effort".
 */
export interface SessionConfig {
  options: ConfigOption[]
}

/** Kiro CLI V2 state (no standard config options). */
interface LegacyConfig {
  agents: Choice[]
  currentAgentId: string | null
  models: Choice[]
  currentModelId: string | null
  /** Reasoning effort levels for the current model (Kiro extension). */
  efforts: Choice[]
  currentEffortId: string | null
}

/** Ids of the options built from LegacyConfig. */
const LEGACY = { agent: "mode", model: "model", effort: "effort" } as const

function legacyOptions(legacy: LegacyConfig): ConfigOption[] {
  const option = (
    id: string,
    name: string,
    category: string,
    choices: Choice[],
    currentId: string | null
  ): ConfigOption => ({ id, name, category, choices, currentId })
  return [
    option(LEGACY.agent, "Agent", "mode", legacy.agents, legacy.currentAgentId),
    option(LEGACY.model, "Model", "model", legacy.models, legacy.currentModelId),
    option(LEGACY.effort, "Effort", "thought_level", legacy.efforts, legacy.currentEffortId),
  ].filter((o) => o.choices.length > 0)
}

/** What a session reports back. Sent to the UI as-is. */
/** A tool call the agent wants to run; the user picks one of `options`. */
export interface PermissionRequest {
  /** The tool call this is about (also sent as a `tool_call` event). */
  toolCallId: string
  title: string
  /** ACP tool kind, e.g. "execute", "edit", "read". */
  kind: string | null
  /** The shell command, for `execute` tools. */
  command: string | null
  /** For a file edit: the change it would make, as a diff against the file as it is now. */
  proposal: Proposal | null
  options: Array<{ id: string; name: string; kind: string }>
  /** The MCP server the tool belongs to, when the agent names it (Claude Code), else null. */
  mcpServer: string | null
  /** The subagent that asks (see SubagentInfo), or null for the session's own agent. */
  subagent: string | null
}

/**
 * A helper agent that the session's agent started (ACP subagents: a child session announced with
 * `subagent_update`). Its own work comes as events tagged with its id. The whole current state.
 */
export interface SubagentInfo {
  /** Its ACP session id. */
  id: string
  /** The subagent that started it, for a nested one; null when the session's agent did. */
  parent: string | null
  /** The parent's title for it, e.g. its task in a few words. */
  title: string | null
  /** The parent's description of it; Claude Code sends the agent type, e.g. "Explore". */
  description: string | null
  /** ACP work state: "running", "idle", "requires_action", "unknown"; null until reported. */
  state: string | null
  /** Why it stopped, when idle: "end_turn", "cancelled", "error", ... */
  stopReason: string | null
  /** The failure, when it stopped with an error. */
  error: string | null
  /** The user may stop it on its own (`session/cancel` on the child). */
  canCancel: boolean
  /** The latest message its parent sent it (its task). */
  task: string | null
  /** The latest message it sent its parent (its result). */
  result: string | null
}

/**
 * Asks the user. Resolves with the chosen option id, or null to cancel. `signal` aborts when the
 * agent withdraws the request or the connection closes.
 */
export type AskPermission = (request: PermissionRequest, signal: AbortSignal) => Promise<string | null>

/**
 * `subagent`: set when the event belongs to a subagent's own work (its id, see SubagentInfo);
 * absent for the session's own agent.
 */
export type AgentEvent =
  | { type: "agent_text"; text: string; subagent?: string }
  /** The model's reasoning before or between its replies (only some models send it). */
  | { type: "agent_thought"; text: string; subagent?: string }
  /** A user message; only sent while an opened session replays its history. */
  | { type: "user_text"; text: string; subagent?: string }
  /** An image of a user message; only sent while an opened session replays its history. */
  | { type: "user_image"; image: Image; subagent?: string }
  /** The agent named or renamed the session. */
  | { type: "title"; title: string }
  /** A tool call started or changed; the whole current state. */
  | { type: "tool_call"; call: ToolCallInfo; subagent?: string }
  /** A subagent was started or changed; the whole current state. */
  | { type: "subagent"; info: SubagentInfo }
  /** The agent's plan (the whole list; empty: none). */
  | { type: "plan"; entries: PlanStep[] }
  /** How full the context window is, and what the session cost so far if told. */
  | ({ type: "usage" } & Usage)
  /** The account's plan limits (the whole list), e.g. Claude's 5-hour and weekly limits. */
  | { type: "quota"; pools: QuotaPool[] }
  /** The slash commands the agent offers (the whole list). */
  | { type: "commands"; commands: Command[] }
  /** The agent changed the selection itself (e.g. a new agent brings its own model). */
  | { type: "config_changed"; config: SessionConfig }
  /**
   * The end of a turn the session can be forked at (`fork(point)`): sent after the turn, live and
   * in a replayed history, so it sits right after the turn's reply in the conversation.
   */
  | { type: "fork_point"; point: number }

/**
 * Kiro's id of one user message, with a hash of the message's text. `session/fork` with the id
 * keeps the conversation up to and including that message's turn. Kiro reports the ids only while
 * a prompt runs, not in a replayed history, so Tango stores them and finds them again by the hash.
 */
export interface MessageId {
  id: string
  hash: string
}

/** How the agent forks a session at a turn: at an ACP session cursor, or at Kiro's message id. */
type ForkStyle = "cursors" | "kiro" | null

/** How long `session/fork` may take (Kiro's V2 engine never answers it). */
const FORK_TIMEOUT_MS = 30_000

const textHash = (text: string) => createHash("sha256").update(text.trim()).digest("hex").slice(0, 16)

/**
 * The turns of the session's own conversation (a user message and what the agent did with it), to
 * fork it at one: a fork point is a turn's index, and the fork keeps that turn and all before it.
 * Turns start with a prompt, or with a user message of a replayed history.
 */
class TurnLog {
  private readonly turns: Array<{ text: string; kiroId: string | null }> = []
  /** The turn of each message ("m:" + id) and tool call ("t:" + id), which cursors are placed at. */
  private readonly entities = new Map<string, number>()
  /** The session cursors the agent announced: the turn each one ends, and whether fork takes it. */
  private readonly cursors = new Map<string, { turn: number; fork: boolean }>()
  /** The last update of the conversation was a user message (with this ACP message id). */
  private afterUser = false
  private userMessageId: string | null = null
  /** The next of the stored Kiro ids to look for (they are in the order of the turns). */
  private nextKnown = 0

  constructor(private readonly known: MessageId[]) {}

  /** The index of the latest turn; -1 before the first. */
  get current() {
    return this.turns.length - 1
  }

  /** A prompt is sent: its turn starts. */
  prompt(text: string) {
    this.turns.push({ text, kiroId: null })
    this.afterUser = true
    this.userMessageId = null
  }

  /**
   * A chunk of a user message in a replay. Returns the turn that ends before it when it starts a
   * new message, else null.
   */
  userChunk(text: string, messageId: string | null): number | null {
    const sameMessage = this.afterUser && (messageId === null || messageId === this.userMessageId)
    this.afterUser = true
    if (sameMessage) {
      if (this.current >= 0) this.turns[this.current].text += text
      return null
    }
    const ended = this.current
    this.turns.push({ text, kiroId: null })
    this.userMessageId = messageId
    if (messageId) this.entities.set(`m:${messageId}`, this.current)
    return ended >= 0 ? ended : null
  }

  /** The agent's output (a message chunk, reasoning or a tool call), named by `entity` if it has an id. */
  output(entity: string | null) {
    this.afterUser = false
    if (entity && this.current >= 0 && !this.entities.has(entity)) this.entities.set(entity, this.current)
  }

  /** Kiro named the message of the running prompt. */
  kiroId(id: string) {
    if (this.current >= 0) this.turns[this.current].kiroId = id
  }

  /** A `cursor_update`: placed at the end of the turn its anchor names. */
  cursor(update: acp.CursorUpdate) {
    const known = this.cursors.get(update.cursorId)
    const turn = known?.turn ?? this.anchorTurn(update.anchor)
    if (turn === null) return
    // Patch semantics: an omitted `capabilities` keeps the earlier value, null clears it.
    const fork = update.capabilities === undefined ? (known?.fork ?? false) : Boolean(update.capabilities?.fork)
    this.cursors.set(update.cursorId, { turn, fork })
  }

  /** The turn that ends at a cursor with this anchor, if it is the end of one. */
  private anchorTurn(anchor: acp.CursorAnchor | null | undefined): number | null {
    if (!anchor) return null
    const { messageId, toolCallId, position, type } = anchor as {
      messageId?: unknown
      toolCallId?: unknown
      position?: unknown
      type?: unknown
    }
    const id =
      typeof messageId === "string" ? `m:${messageId}` : typeof toolCallId === "string" ? `t:${toolCallId}` : null
    const turn = id === null ? undefined : this.entities.get(id)
    if (turn === undefined) return null
    // Before a user message: the end of the turn before it. After anything: the end of its turn
    // (agents place cursors only between turns).
    if (position === "before") return type === "user_message" && turn > 0 ? turn - 1 : null
    return position === "after" ? turn : null
  }

  /**
   * Whether the turn can be forked: with Kiro, only once its id is known (looked up among the
   * stored ones for a replayed turn).
   */
  forkable(style: ForkStyle, turn: number) {
    if (style === "kiro") return this.kiroIdOf(turn) !== null
    return style === "cursors" && turn >= 0 && turn <= this.current
  }

  private kiroIdOf(turn: number): string | null {
    const entry = this.turns[turn]
    if (!entry) return null
    if (entry.kiroId === null) {
      const hash = textHash(entry.text)
      const index = this.known.findIndex((k, i) => i >= this.nextKnown && k.hash === hash)
      if (index !== -1) {
        entry.kiroId = this.known[index].id
        this.nextKnown = index + 1
      }
    }
    return entry.kiroId
  }

  /** What `session/fork` needs, besides the session, to keep the turns up to `turn`. */
  forkParams(style: ForkStyle, turn: number): { cursorId?: string; _meta?: Record<string, unknown> } {
    if (style === "kiro") {
      const id = this.kiroIdOf(turn)
      if (id !== null) return { _meta: { kiro: { messageId: id } } }
    } else if (style === "cursors") {
      let cursorId: string | undefined
      for (const [id, cursor] of this.cursors) if (cursor.turn === turn && cursor.fork) cursorId = id
      if (cursorId !== undefined) return { cursorId }
      // The latest turn: the whole session.
      if (turn === this.current) return {}
    }
    throw new UserError("This turn cannot be forked")
  }

  /** The Kiro ids known of the turns up to `turn` (all by default), oldest first. */
  messageIds(turn = this.current): MessageId[] {
    return this.turns
      .slice(0, turn + 1)
      .flatMap((entry) => (entry.kiroId === null ? [] : [{ id: entry.kiroId, hash: textHash(entry.text) }]))
  }
}

const CLIENT_INFO = { name: "tango", version: "0.0.1" }

/**
 * Kiro V3 tools (`_meta.kiro.toolId`) it runs on its own, not for the user's request: right after
 * session/new, and replayed with the history of an opened session.
 */
const KIRO_INTERNAL_TOOLS = new Set(["fetch_cloud_config"])

/**
 * Claude Code's answer to the launch of a subagent that runs in the background ("Async agent
 * launched successfully. … agentId: …"): meant for the model, not a result. claude-agent-acp
 * (0.117) holds it back only when the launch asked for the background (`run_in_background`), but
 * Claude Code also moves subagents there on its own; it then arrives as the subagent's message to
 * its parent. The real result follows when the subagent hands back.
 */
const BACKGROUND_LAUNCH_ACK = /^\s*Async agent launched successfully\b/

/** Pause before the next prompt after a cancel (see prompt()). */
const CANCEL_SETTLE_MS = 500

/** Invalid input from the user (unknown agent, model, ...). The session stays usable. */
export class UserError extends Error {}

/** A prompt refused because a limit of the account is reached (ACP error -32003). */
export class QuotaExceeded extends UserError {
  constructor(
    message: string,
    /** ISO 8601 time the limit resets, if told. */
    readonly resetsAt: string | null
  ) {
    super(message)
  }
}


/** The start of an agent was called off (the user chose something else meanwhile). */
export class StartCancelled extends Error {
  constructor() {
    super("The agent start was called off")
  }
}

// `models` / `session/set_model` are an unstable ACP feature (not typed in the stable SDK).
interface SessionModelState {
  currentModelId: string
  availableModels: Array<{ modelId: string; name: string; description?: string | null }>
}

// Kiro extension notification: sent after the agent changes, with the agent's model.
/** The parts of Kiro's `session_info_update._meta` that are shown. */
interface KiroInfoMeta {
  kiro?: {
    kind?: string
    /** With kind "user_message_id_assigned": the id of the message of the running prompt. */
    userMessageId?: string
    usagePercentage?: number
    credits?: Array<{ usage: number }>
    contextUsage?: { usagePercentage?: number }
    breakdown?: Record<string, { tokens?: number; percent?: number } | undefined>
  }
}

/** Names for the parts of Kiro's context breakdown; others are spelled out from their key. */
const KIRO_PARTS: Record<string, string> = {
  contextFiles: "Context files",
  tools: "Tools",
  memory: "Memory",
  kiroResponses: "Kiro's replies",
  yourPrompts: "Your prompts",
  sessionFiles: "Session files",
}

function kiroParts(breakdown: NonNullable<NonNullable<KiroInfoMeta["kiro"]>["breakdown"]>) {
  return Object.entries(breakdown).flatMap(([key, part]) =>
    typeof part?.percent === "number"
      ? [
          {
            name: KIRO_PARTS[key] ?? key.replace(/([A-Z])/g, " $1").replace(/^./, (c) => c.toUpperCase()),
            tokens: typeof part.tokens === "number" ? part.tokens : null,
            percent: part.percent,
          },
        ]
      : []
  )
}

const KIRO_AGENT_SWITCHED = "_kiro.dev/agent/switched"
interface KiroAgentSwitched {
  sessionId: string
  agentName: string
  model?: string | null
}

// Kiro extension notification: session metadata, sent after session/new and after model changes.
// `reasoning.support` is "unavailable" (no levels) for models without effort, e.g. haiku and auto.
const KIRO_METADATA = "_kiro.dev/metadata"
interface KiroMetadata {
  sessionId: string
  reasoning?: { support?: string; effort?: string | null; effortLevels?: string[] } | null
}

// Kiro V3 extension request: compacts the session (Kiro's `/compact`). Kiro's built-in commands
// are not in `available_commands_update` (that lists its skills), and a "/compact" prompt goes to
// the model as text; this method is listed in `agentCapabilities._meta.kiro.extensionMethods`.
const KIRO_COMPACT = "_kiro/session/compact"
/**
 * Merges a tool call update's `_meta` into the earlier one, one level deep: Kiro's later updates
 * carry `_meta.kiro` without the `toolId` of the first, which names the tool.
 */
function mergeMeta(
  previous: Record<string, unknown> | null | undefined,
  next: Record<string, unknown> | null | undefined
): Record<string, unknown> | undefined {
  if (!previous || !next) return (next ?? previous) || undefined
  const merged: Record<string, unknown> = { ...previous }
  for (const [key, value] of Object.entries(next)) {
    const before = merged[key]
    const isObject = (v: unknown): v is Record<string, unknown> =>
      typeof v === "object" && v !== null && !Array.isArray(v)
    merged[key] = isObject(before) && isObject(value) ? { ...before, ...value } : value
  }
  return merged
}

/** The command added to Kiro's list for it. */
const KIRO_COMPACT_COMMAND: Command = {
  name: "compact",
  description: "Summarize the conversation to free up the context window",
  hint: null,
}

// Kiro extension request: runs a slash command. Used for `/effort <level>`.
const KIRO_EXECUTE_COMMAND = "_kiro.dev/commands/execute"
interface KiroCommandResult {
  success: boolean
  message?: string
}

/** The text of content blocks (other blocks are left out). */
function blocksText(blocks: acp.ContentBlock[] | null | undefined) {
  return (blocks ?? []).map((block) => (block.type === "text" ? block.text : "")).join("")
}

/** Applies a `subagent_update` (a patch: omitted fields keep their value, null clears them). */
function applySubagentUpdate(info: SubagentInfo, update: acp.SubagentUpdate) {
  if (update.title !== undefined) info.title = update.title ?? null
  if (update.description !== undefined) info.description = update.description ?? null
  if (update.capabilities !== undefined) info.canCancel = Boolean(update.capabilities?.cancel)
  if (update.state !== undefined) {
    const state = update.state
    info.state = state?.state ?? null
    const stop = state?.state === "idle" ? (state as { stopReason?: unknown }).stopReason : null
    info.stopReason = typeof stop === "string" ? stop : null
    const error = stop === "error" ? (state as { error?: { message?: unknown } | null }).error : null
    info.error = typeof error?.message === "string" ? error.message : null
  }
}

/**
 * Kiro's marks on an update (`_meta.kiro`, Kiro CLI 3.10): Kiro has no ACP subagents. It starts one
 * with a tool call of kind "agent-subtask" on the session itself (`isCall`), and the subagent's own
 * work (tool calls, permission requests, text) comes on the session too; all carry the
 * subagent's `agentSubtaskId`.
 */
function kiroSubtaskOf(meta: unknown): { id: string; isCall: boolean } | null {
  const kiro = (meta as { kiro?: { kind?: unknown; agentSubtaskId?: unknown } } | null | undefined)?.kiro
  if (typeof kiro?.agentSubtaskId !== "string") return null
  return { id: kiro.agentSubtaskId, isCall: kiro.kind === "agent-subtask" }
}

/** Applies Kiro's tool call that runs a subagent (see kiroSubtaskOf) to the subagent. */
function applyKiroSubtask(info: SubagentInfo, call: acp.ToolCallUpdate) {
  const input = call.rawInput as { name?: unknown; prompt?: unknown; explanation?: unknown } | null | undefined
  // The agent config it runs, e.g. "general-task-execution"; the parent's reason for it.
  if (typeof input?.name === "string") info.description = input.name
  if (typeof input?.explanation === "string" && input.explanation.trim()) info.title = input.explanation.trim()
  if (typeof input?.prompt === "string") info.task = input.prompt
  const output = (): string | null => {
    const raw = call.rawOutput as unknown
    if (typeof raw === "string") return raw
    const message = (raw as { message?: unknown } | null | undefined)?.message
    if (typeof message === "string") return message
    const text = (call.content ?? []).map((c) => (c.type === "content" ? blocksText([c.content]) : "")).join("")
    return text || null
  }
  if (call.status === "pending" || call.status === "in_progress") {
    info.state = "running"
    info.stopReason = null
    info.error = null
  } else if (call.status === "completed") {
    info.state = "idle"
    info.stopReason = "end_turn"
    info.result = output()
  } else if (call.status === "failed") {
    info.state = "idle"
    info.stopReason = "error"
    info.error = output() ?? "The subagent failed."
  }
}

const choice = (id: string, name: string, description?: string | null): Choice =>
  description ? { id, name, description } : { id, name }

/** The values of a select config option, with groups flattened. */
function selectChoices(option: acp.SessionConfigOption): Choice[] {
  if (option.type !== "select") return []
  return option.options.flatMap((entry) =>
    "group" in entry
      ? entry.options.map((o) => choice(o.value, o.name, o.description))
      : [choice(entry.value, entry.name, entry.description)]
  )
}

/** The select options the user can change (other types are not shown yet). */
function toConfigOptions(options: acp.SessionConfigOption[]): ConfigOption[] {
  return options.flatMap((o) => {
    const choices = selectChoices(o)
    if (o.type !== "select" || choices.length === 0) return []
    return [
      {
        id: o.id,
        name: o.name,
        ...(o.description ? { description: o.description } : {}),
        category: o.category ?? null,
        choices,
        currentId: o.currentValue,
      },
    ]
  })
}

/**
 * What one session of an agent process receives: the messages with its own session id or one of
 * its subagents' (see AgentProcess).
 */
interface SessionRoute {
  /** Whether `sessionId` is one of its subagents (its own id is claimed, see AgentProcess.attach). */
  owns(sessionId: string): boolean
  update(params: acp.SessionNotification): void
  agentSwitched(params: KiroAgentSwitched): void
  metadata(params: KiroMetadata): void
  quota(params: unknown): void
  permission(params: acp.RequestPermissionRequest, signal: AbortSignal): Promise<acp.RequestPermissionResponse>
}

/** Messages of a session id not claimed yet, kept while a session starts; at most this many per id. */
const HELD_LIMIT = 1000
/** How long a retired process lives on after its last session. */
const RETIRE_DELAY_MS = 10_000
/** How long the processes of a connector that is not allowed any more have to close their sessions. */
const STOP_DELAY_MS = 1000

/** Throws when the connector may not be used (any more) for this session. */
export type Guard = () => Promise<void>
const allow: Guard = async () => {}

/**
 * One ACP agent process and its connection. It may serve several sessions (an agent that can
 * close one session, `session/close`, see AgentProcesses): every message from the agent goes to
 * the session it names. A new session's id is known only once `session/new` answers, and the agent
 * may send updates for it before that, so messages of unknown ids are held while a session starts
 * and handed over when it claims its id.
 */
export class AgentProcess {
  readonly connection: acp.ClientConnection
  /** Rejects when the process cannot start or ends. */
  readonly exited: Promise<never>
  /** The agent's `initialize` answer. */
  readonly ready: Promise<acp.InitializeResponse>
  /** Known once `ready`: the agent can close one session, so the process can serve several. */
  shareable = false
  /** `ready` has settled (shareable is known). */
  known = false
  alive = true
  /** No new sessions: stopped a while after its last one (AgentProcesses.restart). */
  private retired = false
  private readonly child: ReturnType<typeof spawn>
  private readonly routes = new Set<SessionRoute>()
  private readonly byId = new Map<string, SessionRoute>()
  /** Sessions that started but have no id yet: while there are any, unknown ids are held. */
  private starting = 0
  private readonly held = new Map<string, Array<(route: SessionRoute) => void>>()

  constructor(readonly connector: Connector, cwd: string) {
    const env = { ...connector.env, ...(connector.skills ? hiddenSkillsEnv(connector.skills) : {}) }
    const child = spawn(connector.command, connector.args, {
      cwd,
      env: { ...process.env, ...env },
      stdio: ["pipe", "pipe", "pipe"],
    })
    this.child = child
    child.stderr?.on("data", (data: Buffer) => {
      process.stderr.write(`[${connector.id}] ${data.toString()}`)
    })
    // Fails the pending requests if the process cannot start or dies.
    this.exited = new Promise<never>((_, reject) => {
      child.once("error", (error: NodeJS.ErrnoException) =>
        reject(
          new Error(
            error.code === "ENOENT"
              ? `Could not start "${connector.command}": not installed (not found on PATH)`
              : `Could not start "${connector.command}": ${error.message}`
          )
        )
      )
      child.once("exit", (code, signal) =>
        reject(new Error(`${connector.name} exited (${signal ?? `code ${code}`})`))
      )
    })
    this.exited.catch(() => {
      this.alive = false
    })

    const app = acp
      .client({ name: CLIENT_INFO.name })
      .onNotification(acp.methods.client.session.update, ({ params }) =>
        this.deliver(params.sessionId, (route) => route.update(params))
      )
      .onNotification(
        KIRO_AGENT_SWITCHED,
        (params) => params as KiroAgentSwitched,
        ({ params }) => this.deliver(params.sessionId, (route) => route.agentSwitched(params))
      )
      .onNotification(
        KIRO_METADATA,
        (params) => params as KiroMetadata,
        ({ params }) => this.deliver(params.sessionId, (route) => route.metadata(params))
      )
      .onNotification(
        QUOTA_STATUS_UPDATE,
        (params) => params,
        // The plan's limits are the account's, not a session's: every session is told.
        ({ params }) => {
          for (const route of this.routes) route.quota(params)
        }
      )
      .onRequest(acp.methods.client.session.requestPermission, async ({ params, signal }) => {
        const route = this.route(params.sessionId)
        return route ? route.permission(params, signal) : { outcome: { outcome: "cancelled" } }
      })
    this.connection = app.connect(
      acp.ndJsonStream(
        Writable.toWeb(child.stdin!) as WritableStream<Uint8Array>,
        Readable.toWeb(child.stdout!) as ReadableStream<Uint8Array>
      )
    )
    child.once("exit", () => this.connection.close())
    // Typed as unknown by the SDK here (the untyped overload is picked).
    this.ready = (
      Promise.race([
        this.connection.agent.request(acp.methods.agent.initialize, {
          protocolVersion: acp.PROTOCOL_VERSION,
          // Subagents come as child sessions of their own (Claude Code), not mixed into this one.
          // Session cursors mark where the conversation can be forked (Claude Code).
          clientCapabilities: { subagents: {}, session: { cursors: {} } },
          clientInfo: CLIENT_INFO,
        }),
        this.exited,
      ]) as Promise<acp.InitializeResponse>
    ).then(
      (init) => {
        this.shareable = Boolean(init.agentCapabilities?.sessionCapabilities?.close)
        this.known = true
        return init
      },
      (error) => {
        this.known = true
        throw error
      }
    )
    this.ready.catch(() => {}) // observed by the sessions that wait for it
  }

  /** The session that `sessionId` belongs to: its own id, or one of its subagents. */
  private route(sessionId: string): SessionRoute | undefined {
    const own = this.byId.get(sessionId)
    if (own) return own
    for (const route of this.routes) if (route.owns(sessionId)) return route
    return undefined
  }

  private deliver(sessionId: unknown, handle: (route: SessionRoute) => void) {
    const route = typeof sessionId === "string" ? this.route(sessionId) : undefined
    if (route) return handle(route)
    // No session id (Kiro's metadata may come without one): the sessions still starting get it.
    if (typeof sessionId !== "string") {
      for (const r of this.routes) if (![...this.byId.values()].includes(r)) handle(r)
      return
    }
    // Maybe a session that is starting, before session/new answered with its id.
    if (this.starting === 0) return
    const list = this.held.get(sessionId) ?? []
    if (list.length < HELD_LIMIT) list.push(handle)
    this.held.set(sessionId, list)
  }

  /**
   * Adds a session that is starting. `claim` gives it its id (and what was held for that id);
   * `detach` removes it: nothing more reaches it.
   */
  attach(route: SessionRoute) {
    this.routes.add(route)
    this.starting++
    let claimed = false
    const started = () => {
      if (claimed) return
      claimed = true
      this.starting--
      if (this.starting === 0) this.held.clear()
    }
    return {
      claim: (sessionId: string) => {
        this.byId.set(sessionId, route)
        const held = this.held.get(sessionId) ?? []
        this.held.delete(sessionId)
        started()
        for (const handle of held) handle(route)
      },
      detach: () => {
        this.routes.delete(route)
        for (const [id, r] of this.byId) if (r === route) this.byId.delete(id)
        started()
        this.stopIfRetired()
      },
    }
  }

  /** How many sessions use the process. */
  get sessions() {
    return this.routes.size
  }

  retire() {
    this.retired = true
    this.stopIfRetired()
  }

  private stopIfRetired() {
    if (!this.retired || this.routes.size > 0) return
    // Not at once: the last session's close, and the delete of an empty one, still go to it.
    setTimeout(() => {
      if (this.routes.size === 0) this.kill()
    }, RETIRE_DELAY_MS).unref()
  }

  kill() {
    this.alive = false
    this.connection.close()
    this.child.kill()
  }
}

/**
 * The agent processes of the server, by connector. An agent that can close one session
 * (`session/close`) keeps one process for all its sessions, so a new session costs one
 * `session/new` (about 130 ms) instead of starting the agent (Kiro: about 1.4 s). The session's
 * folder goes with `session/new`: Kiro's project agents and Claude Code's CLAUDE.md come from
 * there, not from the folder the process started in. Other agents get a process per session, in
 * the session's folder, as before.
 */
export class AgentProcesses {
  /** The process each connector's sessions share (or the first one, until its answer tells). */
  private readonly shared = new Map<string, AgentProcess>()
  private readonly all = new Set<AgentProcess>()
  /** Connectors whose agent cannot close a single session: a process per session. */
  private readonly single = new Set<string>()
  /** The latest restart of each connector (restarted). */
  private readonly restarts = new Map<string, Promise<void>>()

  private spawn(connector: Connector, cwd: string) {
    const proc = new AgentProcess(connector, cwd)
    this.all.add(proc)
    const drop = () => {
      this.all.delete(proc)
      if (this.shared.get(connector.id) === proc) this.shared.delete(connector.id)
    }
    proc.exited.catch(drop)
    proc.ready.then(
      () => {
        if (proc.shareable) return
        this.single.add(connector.id)
        if (this.shared.get(connector.id) === proc) this.shared.delete(connector.id)
      },
      drop
    )
    // Not shared until known: the first session of a connector also finds out whether it can be.
    if (!this.single.has(connector.id) && !this.shared.get(connector.id)?.alive) this.shared.set(connector.id, proc)
    return proc
  }

  /** The process for a new session of the connector in `cwd`: the shared one, or a new one, if `guard` allows it. */
  async get(connector: Connector, cwd: string, guard: Guard = allow): Promise<AgentProcess> {
    const running = this.shared.get(connector.id)
    if (running?.alive && !this.single.has(connector.id)) {
      try {
        await running.ready
        if (running.alive && running.shareable) return running
      } catch {
        // It did not start: a new one below.
      }
    }
    await guard()
    return this.spawn(connector, cwd)
  }

  /** The connector's shared process, if it is running and answered `initialize`. */
  sharedOf(connectorId: string) {
    const proc = this.shared.get(connectorId)
    return proc?.alive && proc.known && proc.shareable ? proc : undefined
  }

  /**
   * Starts the connector's shared process in `cwd` ahead of its first session, and has it make one
   * session it then closes and deletes: an agent's first session takes longest (Kiro: about 560 ms
   * more than later ones). An agent that cannot share its process is stopped again.
   */
  async warm(connector: Connector, cwd: string) {
    if (this.single.has(connector.id) || this.shared.get(connector.id)?.alive) return
    const proc = this.spawn(connector, cwd)
    const init = await proc.ready
    if (!proc.shareable) {
      if (proc.sessions === 0) proc.kill()
      return
    }
    const { sessionId } = await Promise.race([
      proc.connection.agent.request(acp.methods.agent.session.new, { cwd, mcpServers: [] }),
      proc.exited,
    ])
    await Promise.race([proc.connection.agent.request(acp.methods.agent.session.close, { sessionId }), proc.exited])
    if (init.agentCapabilities?.sessionCapabilities?.delete) {
      await Promise.race([proc.connection.agent.request(acp.methods.agent.session.delete, { sessionId }), proc.exited])
    }
  }

  /**
   * Replaces the connector's shared process, if it has one (e.g. its skills changed): new
   * sessions get a new process, started here (unless `start` is false); open ones stay on the old
   * one until they close.
   */
  restart(connector: Connector, cwd: string, start = true) {
    const running = this.shared.get(connector.id)
    if (!running) return this.restarted(connector.id)
    this.shared.delete(connector.id)
    running.retire()
    if (!start) return Promise.resolve()
    const restart = this.warm(connector, cwd)
    this.restarts.set(connector.id, restart.catch(() => {}))
    return restart
  }

  /** Stops the connector's processes: no profile allows it any more. A moment later, for their sessions to be closed first. */
  stop(connectorId: string) {
    this.shared.delete(connectorId)
    const running = [...this.all].filter((proc) => proc.connector.id === connectorId)
    setTimeout(() => {
      for (const proc of running) proc.kill()
    }, STOP_DELAY_MS).unref()
  }

  /** Resolves once the latest restart of the connector is done (also when it failed). */
  restarted(connectorId: string) {
    return this.restarts.get(connectorId) ?? Promise.resolve()
  }

  /** Stops every agent process (the server closes); resolves when they have. */
  closeAll() {
    const stopped = Promise.allSettled([...this.all].map((proc) => proc.exited))
    for (const proc of this.all) proc.kill()
    this.all.clear()
    this.shared.clear()
    return stopped
  }
}

/** The processes of sessions started without a pool of their own (AgentSession.start). */
const defaultProcesses = new AgentProcesses()

/**
 * One ACP session of an agent process (AgentProcess), new or opened from the agent's saved sessions.
 * Prompts sent to the same AgentSession continue the same conversation.
 *
 * We advertise no client capabilities (no fs/*, no terminal/*): the agent runs its tools itself,
 * after asking the user through `askPermission`.
 */
export class AgentSession {
  private sessionId = ""
  private prompting = false
  private cancelledAt = 0
  /** While a prompt waits to be sent: calls it off. */
  private callOff: (() => void) | null = null
  private ended = false
  /** A prompt under way ends with the session: a closed session gets no answer from every agent. */
  private endPrompt: (response: acp.PromptResponse) => void = () => {}
  private readonly closed = new Promise<acp.PromptResponse>((resolve) => (this.endPrompt = resolve))
  /** Kiro CLI V2 state; unused once the agent sends standard config options. */
  private readonly legacy: LegacyConfig = {
    agents: [],
    currentAgentId: null,
    models: [],
    currentModelId: null,
    efforts: [],
    currentEffortId: null,
  }
  /** Standard config options, once the agent sent them (then `legacy` is not used). */
  private standard: ConfigOption[] | null = null
  /**
   * True while a request (session/new, set_model, set_effort) waits for the
   * metadata that follows it. That request reports the result itself, so the metadata handler
   * only reports changes that arrive while nothing is waiting.
   */
  private awaitingReasoning = true
  private effortWaiters: Array<() => void> = []

  /** The agent supports `session/list`. */
  /** The agent supports `session/load` (opening a saved session, also in another folder). */
  canLoad = false
  /** The agent takes images in prompts. */
  canImage = false
  /** "/compact" is run with Kiro's compact method instead of being sent as a prompt. */
  canCompact = false

  /** The agent can delete saved sessions (`session/delete`). */
  canDelete = false

  private constructor(
    readonly connector: Connector,
    /** The folder the agent works in (the session's, given with session/new). */
    readonly cwd: string,
    private readonly connection: acp.ClientConnection,
    /** The process: shared with other sessions of the connector, or this session's own. */
    private readonly proc: AgentProcess,
    /** Closes the session, or stops its process when it has one of its own (once). */
    private readonly end: () => Promise<void>,
    /** The subagents its agent started, by id. */
    private readonly subagents: Map<string, SubagentInfo>,
    private readonly onEvent: (event: AgentEvent) => void,
    /** The conversation's turns, where it can be forked. */
    private readonly turns: TurnLog,
    private readonly forkStyle: ForkStyle,
    private readonly guard: Guard
  ) {}

  /** The ACP session id. */
  get id() {
    return this.sessionId
  }

  /** The options and their current values (a copy). */
  get config(): SessionConfig {
    return structuredClone({ options: this.standard ?? legacyOptions(this.legacy) })
  }

  /**
   * Starts a session of the connector's agent in `cwd`, new or the saved session `openId`
   * (ACP `session/load`; the agent replays its history as events before this resolves). The
   * agent's process comes from `processes`: its shared one when the agent can share one.
   * Aborting `signal` rejects with StartCancelled and closes what was started. `messageIds`: Kiro's
   * ids of the saved session's messages, as `messageIds` returned them before (see MessageId).
   */
  static async start(
    connector: Connector,
    cwd: string,
    onEvent: (event: AgentEvent) => void,
    askPermission: AskPermission,
    openId?: string,
    signal?: AbortSignal,
    messageIds: MessageId[] = [],
    /** More folders the agent may work in besides cwd (a project's; ACP additionalDirectories). */
    additionalDirectories: string[] = [],
    processes: AgentProcesses = defaultProcesses,
    /** Asked right before anything is given to the agent, now and later (ask). */
    guard: Guard = allow
  ): Promise<AgentSession> {
    if (signal?.aborted) throw new StartCancelled()
    // Only when there are some: an agent that does not know the field may refuse it.
    const extra = additionalDirectories.length ? { additionalDirectories } : {}
    let cancel: (error: Error) => void = () => {}
    const aborted = new Promise<never>((_, reject) => {
      cancel = reject
    })
    aborted.catch(() => {}) // only observed through Promise.race below
    const onAbort = () => cancel(new StartCancelled())
    signal?.addEventListener("abort", onAbort, { once: true })
    let proc: AgentProcess
    try {
      const getting = processes.get(connector, cwd, guard)
      // Called off while the shared process starts: a process nobody uses then is stopped.
      getting.then((p) => signal?.aborted && p.sessions === 0 && p.ready.then(() => !p.shareable && p.kill(), () => p.kill()), () => {})
      proc = await Promise.race([getting, aborted])
    } catch (error) {
      signal?.removeEventListener("abort", onAbort)
      throw error
    }
    const { connection, exited } = proc
    /** A request that fails when the process ends or the start is called off. */
    const until = <T>(request: Promise<T>) => Promise.race([request, exited, aborted])
    // Assigned once session/new has answered. Kiro may send its metadata before that, so the
    // latest reasoning info is kept and applied when the session exists.
    let session: AgentSession | undefined
    let earlyReasoning: KiroMetadata["reasoning"] | undefined
    // Latest known state of each tool call. Kiro's permission request repeats only part of it
    // (no `kind`), so it is completed from the `tool_call` update sent just before.
    const toolCalls = new Map<string, acp.ToolCallUpdate>()
    /** Ids of Kiro's own housekeeping tool calls (KIRO_INTERNAL_TOOLS), not shown. */
    const hiddenToolCalls = new Set<string>()
    /** The subagents (child sessions) the agent announced, by id. */
    const subagents = new Map<string, SubagentInfo>()
    /** Messages between sessions (see session_message below), by session and message id. */
    const messages = new Map<string, { sender: string | null; recipient: string | null; text: string }>()
    /** The session's own id; known at once for an opened one, else once session/new answered. */
    let rootId = openId
    /** Kiro's context use and credits come one at a time; the latest of both is reported. */
    const kiroUsage: Usage = { percent: 0, used: null, size: null, cost: null, parts: null }
    /** Kiro can compact the session (KIRO_COMPACT); known once `initialize` answered. */
    let kiroCompact = false
    const turns = new TurnLog(messageIds)
    /** How the agent forks a session (`session/fork`); known once `initialize` answered. */
    let forkStyle: ForkStyle = null
    /** Tells where the conversation can be forked: at the end of `turn`. */
    const forkPoint = (turn: number) => {
      if (turns.forkable(forkStyle, turn)) onEvent({ type: "fork_point", point: turn })
    }

    // What the process hands this session: the messages with its id or a subagent's.
    const route: SessionRoute = {
      owns: (id) => subagents.has(id),
      update: (params) => {
        const { update } = params
        // A Kiro subagent: its tool call is shown as the subagent, not as a tool call.
        const kiroTask = kiroSubtaskOf((update as { _meta?: unknown })._meta)
        if (
          kiroTask?.isCall &&
          (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") &&
          (rootId === undefined || params.sessionId === rootId)
        ) {
          turns.output(`t:${update.toolCallId}`)
          const { sessionUpdate: _, ...change } = update
          const previous = toolCalls.get(change.toolCallId)
          const call = { ...previous, ...change, _meta: mergeMeta(previous?._meta, change._meta) }
          toolCalls.set(call.toolCallId, call)
          let info = subagents.get(kiroTask.id)
          if (!info) {
            info = {
              id: kiroTask.id,
              parent: null,
              title: null,
              description: null,
              state: null,
              stopReason: null,
              error: null,
              canCancel: false,
              task: null,
              result: null,
            }
            subagents.set(info.id, info)
          }
          applyKiroSubtask(info, call)
          onEvent({ type: "subagent", info: { ...info } })
          return
        }
        // Updates of a subagent come with its own session id (Kiro: tagged with its id); those of
        // an unknown session are dropped (they would mix into the conversation or change the
        // session's settings).
        const child = subagents.get(params.sessionId) ?? (kiroTask ? subagents.get(kiroTask.id) : undefined)
        if (!child && rootId !== undefined && params.sessionId !== rootId) return
        const tag = child ? { subagent: child.id } : {}
        // The session's own conversation: its turns, and where it can be forked.
        if (!child) {
          if (update.sessionUpdate === "agent_message_chunk" || update.sessionUpdate === "agent_thought_chunk") {
            turns.output(update.messageId ? `m:${update.messageId}` : null)
          } else if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") {
            turns.output(`t:${update.toolCallId}`)
          } else if (update.sessionUpdate === "cursor_update") {
            turns.cursor(update)
            return
          } else if (update.sessionUpdate === "user_message_chunk" && !session?.prompting) {
            // A user message of a replay starts a turn: the turn before it can be forked here.
            const text = update.content.type === "text" ? update.content.text : ""
            const ended = turns.userChunk(text, update.messageId ?? null)
            if (ended !== null) forkPoint(ended)
          }
        }
        if (update.sessionUpdate === "subagent_update") {
          let info = subagents.get(update.sessionId)
          if (!info) {
            info = {
              id: update.sessionId,
              parent: child?.id ?? null,
              title: null,
              description: null,
              state: null,
              stopReason: null,
              error: null,
              canCancel: false,
              task: null,
              result: null,
            }
            subagents.set(info.id, info)
          }
          applySubagentUpdate(info, update)
          onEvent({ type: "subagent", info: { ...info } })
        } else if (
          update.sessionUpdate === "session_message" ||
          update.sessionUpdate === "session_message_chunk"
        ) {
          // Messages between a parent and its subagent (its task, its result). Sent on both
          // sessions; the copy on the parent's session is used. A message is upserted by id
          // (content replaced) or streamed in chunks; its sender and recipient may come later.
          const key = `${params.sessionId} ${update.messageId}`
          const message = messages.get(key) ?? { sender: null, recipient: null, text: "" }
          messages.set(key, message)
          if (update.sessionUpdate === "session_message_chunk") {
            message.text += blocksText([update.content])
          } else {
            if (update.senderSessionId !== undefined) message.sender = update.senderSessionId ?? null
            if (update.recipientSessionId !== undefined) {
              message.recipient = update.recipientSessionId ?? null
            }
            if (update.content !== undefined) message.text = blocksText(update.content)
          }
          const own = child?.id ?? null
          const to = message.recipient ? subagents.get(message.recipient) : undefined
          const from = message.sender ? subagents.get(message.sender) : undefined
          if (to && to.parent === own && message.sender === params.sessionId) {
            to.task = message.text
            onEvent({ type: "subagent", info: { ...to } })
          } else if (
            from &&
            from.parent === own &&
            message.recipient === params.sessionId &&
            !BACKGROUND_LAUNCH_ACK.test(message.text)
          ) {
            from.result = message.text
            onEvent({ type: "subagent", info: { ...from } })
          }
        } else if (update.sessionUpdate === "agent_message_chunk" && update.content.type === "text") {
          onEvent({ type: "agent_text", text: update.content.text, ...tag })
        } else if (update.sessionUpdate === "agent_thought_chunk" && update.content.type === "text") {
          onEvent({ type: "agent_thought", text: update.content.text, ...tag })
        } else if (update.sessionUpdate === "user_message_chunk" && update.content.type === "text") {
          onEvent({ type: "user_text", text: update.content.text, ...tag })
        } else if (update.sessionUpdate === "user_message_chunk" && update.content.type === "image") {
          const { mimeType, data } = update.content
          onEvent({ type: "user_image", image: { mimeType, data }, ...tag })
        } else if (child) {
          // A subagent's own settings, title, ... are not the session's.
          if (update.sessionUpdate !== "tool_call" && update.sessionUpdate !== "tool_call_update") return
          const { sessionUpdate: _, ...change } = update
          const call = { ...toolCalls.get(change.toolCallId), ...change }
          toolCalls.set(call.toolCallId, call)
          onEvent({ type: "tool_call", call: summarizeToolCall(call), subagent: child.id })
        } else if (update.sessionUpdate === "plan") {
          onEvent({
            type: "plan",
            entries: update.entries.map(({ content, status }) => ({ content, status })),
          })
        } else if (update.sessionUpdate === "usage_update") {
          const cost = update.cost ? { amount: update.cost.amount, currency: update.cost.currency } : null
          const percent = update.size > 0 ? (update.used / update.size) * 100 : 0
          const model = (update._meta as Record<string, unknown> | null | undefined)?.["_claude/model"]
          onEvent({
            type: "usage",
            percent,
            used: update.used,
            size: update.size,
            cost,
            model: typeof model === "string" ? model : null,
          })
        } else if (update.sessionUpdate === "available_commands_update") {
          const commands: Command[] = update.availableCommands.map((c) => ({
            name: c.name,
            description: c.description,
            hint: c.input && "hint" in c.input ? String(c.input.hint) : null,
          }))
          if (kiroCompact && !commands.some((c) => c.name === "compact")) commands.push(KIRO_COMPACT_COMMAND)
          onEvent({ type: "commands", commands })
        } else if (update.sessionUpdate === "session_info_update") {
          if (update.title) onEvent({ type: "title", title: update.title })
          // Kiro has no usage_update: it puts the same into the session's info.
          const kiro = (update._meta as KiroInfoMeta | null | undefined)?.kiro
          if (child || !kiro) return
          if (kiro.kind === "user_message_id_assigned") {
            // The id session/fork takes for this turn (Kiro sends it only live).
            if (typeof kiro.userMessageId === "string" && session?.prompting) turns.kiroId(kiro.userMessageId)
            return
          }
          if (kiro.breakdown) {
            kiroUsage.parts = kiroParts(kiro.breakdown)
            if (typeof kiro.contextUsage?.usagePercentage === "number") {
              kiroUsage.percent = kiro.contextUsage.usagePercentage
            }
          } else if (kiro.kind === "context_usage" && typeof kiro.usagePercentage === "number") {
            kiroUsage.percent = kiro.usagePercentage
          } else if (kiro.kind === "session_usage" && kiro.credits?.[0]) {
            kiroUsage.cost = { amount: kiro.credits[0].usage, currency: "credits" }
          } else {
            return
          }
          onEvent({ type: "usage", ...kiroUsage })
        } else if (
          update.sessionUpdate === "tool_call" ||
          update.sessionUpdate === "tool_call_update"
        ) {
          // Only tool calls of a prompt, or of the history an opened session replays. Kiro V3
          // runs one on its own right after session/new ("Fetching your cloud config"), which
          // would make a new conversation look started.
          const replaying = openId !== undefined && !session
          if (!replaying && !session?.prompting) return
          // Kiro saves that startup call in the history too; hide it in replays (its updates
          // carry only the id).
          const kiroTool = (update._meta as { kiro?: { toolId?: string } } | null | undefined)?.kiro
            ?.toolId
          if (kiroTool && KIRO_INTERNAL_TOOLS.has(kiroTool)) hiddenToolCalls.add(update.toolCallId)
          if (hiddenToolCalls.has(update.toolCallId)) return
          const { sessionUpdate: _, ...change } = update
          const previous = toolCalls.get(change.toolCallId)
          // Kiro's "failed" update renames the call to its bare tool name ("shell"); keep the
          // descriptive title ("Running: echo hi") from the earlier tool_call.
          const toolName = (previous?._meta as { kiro?: { toolName?: string } } | null | undefined)
            ?.kiro?.toolName
          if (previous?.title && toolName && change.title === toolName) delete change.title
          const call = { ...previous, ...change, _meta: mergeMeta(previous?._meta, change._meta) }
          toolCalls.set(call.toolCallId, call)
          onEvent({ type: "tool_call", call: summarizeToolCall(call) })
        } else if (update.sessionUpdate === "current_mode_update" && session) {
          // With config options the mode is also an option (normally updated with it).
          const mode = session.standard?.find((o) => o.category === "mode")
          if (mode) mode.currentId = update.currentModeId
          else session.legacy.currentAgentId = update.currentModeId
          onEvent({ type: "config_changed", config: session.config })
        } else if (update.sessionUpdate === "config_option_update" && session?.standard) {
          // Kiro sends one before the session/new answer too; that answer is used instead.
          if (session.applyConfigOptions(update.configOptions)) {
            onEvent({ type: "config_changed", config: session.config })
          }
        }
      },
      agentSwitched: (params) => {
        if (!session || params.sessionId !== session.sessionId || session.standard) return
        const legacy = session.legacy
        legacy.currentAgentId = params.agentName
        if (params.model && params.model !== legacy.currentModelId) {
          legacy.currentModelId = params.model
          // Kiro sends no effort metadata after an agent switch (only with the next prompt),
          // so the old model's levels no longer apply and the new ones are not known yet.
          legacy.efforts = []
          legacy.currentEffortId = null
        }
        onEvent({ type: "config_changed", config: session.config })
      },
      metadata: (params) => {
        if (!params.reasoning) return
        if (!session) {
          earlyReasoning = params.reasoning
          return
        }
        if (params.sessionId !== session.sessionId) return
        const unsolicited = !session.awaitingReasoning
        if (session.applyReasoning(params.reasoning) && unsolicited) {
          onEvent({ type: "config_changed", config: session.config })
        }
      },
      quota: (params) => onEvent({ type: "quota", pools: readQuota(params) }),
      permission: async (params, signal) => {
        const call = { ...toolCalls.get(params.toolCall.toolCallId), ...params.toolCall }
        const input = call.rawInput as { command?: unknown } | null | undefined
        // The agent's own diff is empty (Kiro) or only a few lines (Claude Code) at this point.
        const proposal = await proposeChange(call, cwd)
        // Kiro asks for its subagents on the session itself; their tool call names them.
        const kiroTask = kiroSubtaskOf(toolCalls.get(params.toolCall.toolCallId)?._meta)
        const optionId = await askPermission(
          {
            toolCallId: call.toolCallId,
            title: call.title ?? "Run a tool",
            kind: call.kind ?? null,
            // Only shell tools: Kiro's file tool also has a `command` ("create", "append", ...).
            command:
              call.kind === "execute" && typeof input?.command === "string" ? input.command : null,
            proposal,
            options: params.options.map((o) => ({ id: o.optionId, name: o.name, kind: o.kind })),
            mcpServer: mcpServerOf(call._meta),
            subagent: subagents.has(params.sessionId)
              ? params.sessionId
              : kiroTask && subagents.has(kiroTask.id)
                ? kiroTask.id
                : null,
          },
          signal
        )
        // Only an option the agent offered counts; anything else cancels.
        return optionId && params.options.some((o) => o.optionId === optionId)
          ? { outcome: { outcome: "selected", optionId } }
          : { outcome: { outcome: "cancelled" } }
      },
    }

    const handle = proc.attach(route)
    /** The session the agent made for this start, once known (to close it again). */
    let createdId: string | undefined = openId
    let ending: Promise<void> | null = null
    const closeCreated = (sessionId: string) =>
      connection.agent.request(acp.methods.agent.session.close, { sessionId }).then(
        () => {},
        () => {}
      )
    // Once: a process of its own is stopped; a shared one only closes this session.
    const end = () =>
      (ending ??= (async () => {
        handle.detach()
        try {
          await proc.ready
        } catch {
          proc.kill()
          return
        }
        if (!proc.shareable) {
          if (proc.sessions === 0) proc.kill()
          return
        }
        if (createdId) await closeCreated(createdId)
      })())

    try {
      const init = await until(proc.ready)
      if (openId !== undefined && !init.agentCapabilities?.loadSession) {
        throw new UserError(`${connector.name} cannot open saved sessions`)
      }
      // Kiro marks that its fork takes a message id; other agents take a session cursor.
      const fork = init.agentCapabilities?.sessionCapabilities?.fork
      const kiroFork = (fork?._meta as { kiro?: { messageId?: unknown } } | null | undefined)?.kiro?.messageId
      forkStyle = !fork ? null : kiroFork === true ? "kiro" : "cursors"
      const extensions = (
        init.agentCapabilities?._meta as { kiro?: { extensionMethods?: unknown } } | null | undefined
      )?.kiro?.extensionMethods
      kiroCompact = Array.isArray(extensions) && extensions.includes(KIRO_COMPACT)
      let response: acp.NewSessionResponse | (acp.LoadSessionResponse & { sessionId: string })
      if (openId === undefined) {
        await until(guard())
        const request = connection.agent.request(acp.methods.agent.session.new, { cwd, mcpServers: [], ...extra })
        // Called off before it answered: the session it makes is closed again.
        request.then(
          (r) => {
            createdId = r.sessionId
            if (ending && proc.shareable) void closeCreated(r.sessionId)
          },
          () => {}
        )
        response = await until(request)
        // What the agent sent for it meanwhile comes now, before the session exists (as it came
        // before session/new answered).
        handle.claim(response.sessionId)
      } else {
        handle.claim(openId)
        await until(guard())
        response = {
          sessionId: openId,
          ...(await until(
            connection.agent.request(acp.methods.agent.session.load, {
              sessionId: openId,
              cwd,
              mcpServers: [],
              // Sent again on every load (Kiro V3 asks for it).
              ...extra,
            })
          )),
        }
      }

      session = new AgentSession(connector, cwd, connection, proc, end, subagents, onEvent, turns, forkStyle, guard)
      session.sessionId = response.sessionId
      rootId = response.sessionId
      session.canLoad = Boolean(init.agentCapabilities?.loadSession)
      session.canDelete = Boolean(init.agentCapabilities?.sessionCapabilities?.delete)
      session.canImage = Boolean(init.agentCapabilities?.promptCapabilities?.image)
      session.canCompact = kiroCompact
      // The plan's limits (Claude Code); later changes come as quota/status_update.
      if ((init.agentCapabilities as { quota?: unknown } | undefined)?.quota) {
        connection.agent.request(QUOTA_STATUS, {}).then(
          (status) => onEvent({ type: "quota", pools: readQuota(status) }),
          () => {}
        )
      }
      if (response.modes) {
        session.legacy.agents = response.modes.availableModes.map((m) =>
          choice(m.id, m.name, m.description)
        )
        session.legacy.currentAgentId = response.modes.currentModeId
      }
      const models = (response as { models?: SessionModelState | null }).models
      if (models) {
        session.legacy.models = models.availableModels.map((m) =>
          choice(m.modelId, m.name, m.description)
        )
        session.legacy.currentModelId = models.currentModelId
      }
      if (response.configOptions?.length) {
        session.applyConfigOptions(response.configOptions)
        session.settleReasoning() // no Kiro metadata to wait for
      } else if (earlyReasoning) {
        session.applyReasoning(earlyReasoning)
      }
      // Not allowed any more since it was sent.
      await guard()
      if (signal?.aborted) throw new StartCancelled()
      // The end of a replayed history is the end of its last turn.
      if (openId !== undefined && turns.current >= 0) forkPoint(turns.current)
      return session
    } catch (error) {
      void end()
      throw signal?.aborted ? new StartCancelled() : error
    } finally {
      signal?.removeEventListener("abort", onAbort)
    }
  }

  /** The effort levels of a model, asked with a session that is made and deleted again. */
  static async listEfforts(connector: Connector, cwd: string, model: string, processes = defaultProcesses) {
    const session = await AgentSession.start(
      connector,
      cwd,
      () => {},
      async () => null,
      undefined,
      undefined,
      [],
      [],
      processes
    )
    try {
      const option = session.config.options.find((o) => o.category === "model")
      if (option && option.currentId !== model) await session.setOption(option.id, model)
      await session.whenEffortsKnown()
      return session.config.options.find((o) => o.category === "thought_level")?.choices ?? []
    } finally {
      await session.deleteFromAgent().catch(() => {})
    }
  }

  /**
   * Removes a saved session from the agent's own history (ACP `session/delete`): with the
   * connector's shared process when one runs, else with a process of its own. Returns false if
   * the agent cannot delete sessions.
   */
  static async deleteSaved(connector: Connector, cwd: string, sessionId: string, processes = defaultProcesses) {
    const shared = processes.sharedOf(connector.id)
    if (shared) {
      const init = await shared.ready
      if (!init.agentCapabilities?.sessionCapabilities?.delete) return false
      await Promise.race([shared.connection.agent.request(acp.methods.agent.session.delete, { sessionId }), shared.exited])
      return true
    }
    const child = spawn(connector.command, connector.args, {
      cwd,
      env: connector.env ? { ...process.env, ...connector.env } : process.env,
      stdio: ["pipe", "pipe", "ignore"],
    })
    const failed = new Promise<never>((_, reject) => {
      child.once("error", reject)
      child.once("exit", () => reject(new Error(`${connector.name} exited`)))
    })
    failed.catch(() => {})
    const connection = acp
      .client({ name: CLIENT_INFO.name })
      .connect(
        acp.ndJsonStream(
          Writable.toWeb(child.stdin) as WritableStream<Uint8Array>,
          Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>
        )
      )
    try {
      const init = (await Promise.race([
        connection.agent.request(acp.methods.agent.initialize, {
          protocolVersion: acp.PROTOCOL_VERSION,
          clientCapabilities: {},
          clientInfo: CLIENT_INFO,
        }),
        failed,
      ])) as acp.InitializeResponse
      if (!init.agentCapabilities?.sessionCapabilities?.delete) return false
      await Promise.race([
        connection.agent.request(acp.methods.agent.session.delete, { sessionId }),
        failed,
      ])
      return true
    } finally {
      connection.close()
      child.kill()
    }
  }

  /**
   * The models the agent offers and its agent configs (the values of `connector.agentOption`), asked
   * with a process of its own in `cwd`: it starts a session to read them and deletes that session
   * again where the agent can (Kiro saves every session).
   */
  static async listChoices(connector: Connector, cwd: string): Promise<{ models: Choice[]; agents: Choice[] }> {
    const child = spawn(connector.command, connector.args, {
      cwd,
      env: connector.env ? { ...process.env, ...connector.env } : process.env,
      stdio: ["pipe", "pipe", "ignore"],
    })
    const failed = new Promise<never>((_, reject) => {
      child.once("error", (error: NodeJS.ErrnoException) =>
        reject(
          new UserError(
            error.code === "ENOENT"
              ? `Could not start "${connector.command}": not installed (not found on PATH)`
              : `Could not start "${connector.command}": ${error.message}`
          )
        )
      )
      child.once("exit", () => reject(new UserError(`${connector.name} exited`)))
    })
    failed.catch(() => {})
    const connection = acp
      .client({ name: CLIENT_INFO.name })
      // Its updates (settings, Kiro's startup tool call) are not needed.
      .onNotification(acp.methods.client.session.update, () => {})
      .connect(
        acp.ndJsonStream(
          Writable.toWeb(child.stdin) as WritableStream<Uint8Array>,
          Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>
        )
      )
    try {
      const init = (await Promise.race([
        connection.agent.request(acp.methods.agent.initialize, {
          protocolVersion: acp.PROTOCOL_VERSION,
          clientCapabilities: {},
          clientInfo: CLIENT_INFO,
        }),
        failed,
      ])) as acp.InitializeResponse
      const response = await Promise.race([
        connection.agent.request(acp.methods.agent.session.new, { cwd, mcpServers: [] }),
        failed,
      ])
      // Standard config options (Kiro V3, Claude Code), else Kiro V2's unstable `models` and modes.
      const options = toConfigOptions(response.configOptions ?? [])
      const option = options.find((o) => o.category === "model")
      const legacy = (response as { models?: SessionModelState | null }).models
      const models =
        option?.choices ?? legacy?.availableModels.map((m) => choice(m.modelId, m.name, m.description)) ?? []
      const agentOption = options.find((o) => o.id === connector.agentOption)
      const agents =
        agentOption?.choices ??
        (connector.agentOption === LEGACY.agent && !response.configOptions?.length
          ? (response.modes?.availableModes.map((m) => choice(m.id, m.name, m.description)) ?? [])
          : [])
      if (init.agentCapabilities?.sessionCapabilities?.delete) {
        await Promise.race([
          connection.agent.request(acp.methods.agent.session.delete, { sessionId: response.sessionId }),
          failed,
        ]).catch(() => {}) // a leftover empty session is no reason to fail
      }
      return { models, agents }
    } finally {
      connection.close()
      child.kill()
    }
  }

  /** Takes the agent's config options as the new state; returns true if anything changed. */
  private applyConfigOptions(options: acp.SessionConfigOption[]) {
    const before = JSON.stringify(this.standard)
    this.standard = toConfigOptions(options)
    return JSON.stringify(this.standard) !== before
  }

  /**
   * Updates the effort levels from Kiro metadata; returns true if anything changed.
   * `effort` is missing when the model uses its default level (currentEffortId stays null).
   */
  private applyReasoning(reasoning: NonNullable<KiroMetadata["reasoning"]>) {
    const levels = reasoning.effortLevels ?? []
    const current = levels.length > 0 ? (reasoning.effort ?? null) : null
    const legacy = this.legacy
    const changed =
      current !== legacy.currentEffortId ||
      levels.join() !== legacy.efforts.map((e) => e.id).join()
    legacy.efforts = levels.map((level) => choice(level, level))
    legacy.currentEffortId = current
    this.settleReasoning()
    return changed
  }

  private settleReasoning() {
    this.awaitingReasoning = false
    for (const resolve of this.effortWaiters.splice(0)) resolve()
  }

  /**
   * Waits for the effort metadata that follows a request, or until the timeout passes (agents
   * other than Kiro never send it; later metadata is then reported as a normal change).
   */
  whenEffortsKnown(timeoutMs = 1000): Promise<void> {
    if (!this.awaitingReasoning) return Promise.resolve()
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.settleReasoning()
        resolve()
      }, timeoutMs)
      this.effortWaiters.push(() => {
        clearTimeout(timer)
        resolve()
      })
    })
  }

  /**
   * Sets a config option to one of its values. Checked against the list first: Kiro accepts
   * unknown model ids and only fails on the next prompt.
   */
  async setOption(optionId: string, value: string) {
    const option = this.config.options.find((o) => o.id === optionId)
    if (!option) throw new UserError(`Unknown setting "${optionId}"`)
    if (!option.choices.some((c) => c.id === value)) {
      throw new UserError(`"${value}" is not available for ${option.name}`)
    }
    return this.ask(() => this.sendOption(optionId, value))
  }

  private async sendOption(optionId: string, value: string) {
    if (this.standard) {
      // The answer is the new state of all options (one change may change others).
      const response = await this.connection.agent.request(
        acp.methods.agent.session.setConfigOption,
        { sessionId: this.sessionId, configId: optionId, value }
      )
      this.applyConfigOptions(response.configOptions)
    } else if (optionId === LEGACY.agent) {
      await this.connection.agent.request(acp.methods.agent.session.setMode, {
        sessionId: this.sessionId,
        modeId: value,
      })
      this.legacy.currentAgentId = value
    } else if (optionId === LEGACY.model) {
      this.awaitingReasoning = true
      await this.connection.agent.request("session/set_model", {
        sessionId: this.sessionId,
        modelId: value,
      })
      this.legacy.currentModelId = value
      await this.whenEffortsKnown() // effort levels depend on the model
    } else {
      // Kiro `/effort <level>`.
      this.awaitingReasoning = true
      const result = await this.connection.agent.request<KiroCommandResult>(KIRO_EXECUTE_COMMAND, {
        sessionId: this.sessionId,
        command: { command: "effort", args: { value } },
      })
      if (!result?.success) {
        this.settleReasoning()
        throw new UserError(result?.message ?? "Could not set effort")
      }
      this.legacy.currentEffortId = value
      await this.whenEffortsKnown()
    }
  }

  /** Kiro's `/compact`: the agent goes on from a summary of the conversation. */
  async compact() {
    const result = await this.ask(() =>
      this.connection.agent.request<{ success?: boolean }>(KIRO_COMPACT, { sessionId: this.sessionId })
    )
    if (!result?.success) throw new UserError(`${this.connector.name} could not compact the conversation`)
  }

  /** Sends one prompt; resolves when the agent ends its turn, or with null when it was stopped before it was sent. */
  async prompt(text: string, images: Image[] = []): Promise<acp.StopReason | null> {
    if (images.length > 0 && !this.canImage) throw new UserError(`${this.connector.name} does not take images`)
    const prompt: acp.ContentBlock[] = [
      ...(text ? [{ type: "text" as const, text }] : []),
      ...images.map((image) => ({ type: "image" as const, ...image })),
    ]
    this.prompting = true
    let callOff = () => {}
    const calledOff = new Promise<null>((resolve) => (callOff = () => resolve(null)))
    this.callOff = callOff
    try {
      // Kiro answers a prompt sent right after a cancelled turn with "cancelled" and shifts its
      // replies by one turn; a short pause after a cancel avoids that (200 ms was enough in tests).
      const sinceCancel = Date.now() - this.cancelledAt
      if (sinceCancel < CANCEL_SETTLE_MS) {
        await Promise.race([new Promise((resolve) => setTimeout(resolve, CANCEL_SETTLE_MS - sinceCancel)), calledOff])
      }
      // Stopped before it was sent: also while it is checked.
      const stopped = () => this.ended || this.callOff !== callOff
      if (stopped()) return null
      const response = await this.ask(() => {
        if (stopped()) return null
        this.callOff = null
        this.turns.prompt(text)
        return Promise.race([
          this.connection.agent.request(acp.methods.agent.session.prompt, { sessionId: this.sessionId, prompt }),
          this.closed,
        ])
      })
      if (!response) return null
      if (this.turns.forkable(this.forkStyle, this.turns.current)) {
        this.onEvent({ type: "fork_point", point: this.turns.current })
      }
      return response.stopReason
    } catch (error) {
      const { code, message, data } = (error ?? {}) as { code?: number; message?: string; data?: unknown }
      if (code === -32003) {
        const resetsAt = (data as { resetsAt?: unknown } | null)?.resetsAt
        throw new QuotaExceeded(
          `${this.connector.name}: a usage limit of your plan is reached${message && message !== "Quota exceeded" ? ` (${message})` : ""}.`,
          typeof resetsAt === "string" ? resetsAt : null
        )
      }
      throw error
    } finally {
      this.prompting = false
      this.callOff = null
    }
  }

  /** Everything that gives the agent something passes here: checked right before it is sent. */
  private async ask<T>(send: () => Promise<T> | T): Promise<T> {
    await this.guard()
    return send()
  }

  /**
   * Copies the conversation up to and including the turn `point` (of a fork_point event) into a
   * new session of the agent (ACP `session/fork`), which the agent saves; returns its id. This
   * session stays as it is.
   */
  async fork(point: number): Promise<string> {
    if (this.prompting) throw new UserError("Wait for the reply to finish before forking")
    const where = this.turns.forkParams(this.forkStyle, point)
    let timer: NodeJS.Timeout | undefined
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new UserError(`${this.connector.name} did not answer the fork`)),
        FORK_TIMEOUT_MS
      )
    })
    try {
      const response = await Promise.race([
        this.ask(() =>
          this.connection.agent.request(acp.methods.agent.session.fork, {
            sessionId: this.sessionId,
            cwd: this.cwd,
            mcpServers: [],
            ...where,
          })
        ),
        timeout,
      ])
      return response.sessionId
    } catch (error) {
      // The agent refused (e.g. Kiro: an unknown message): this session is fine.
      const { code, message, data } = (error ?? {}) as { code?: unknown; message?: string; data?: unknown }
      if (typeof code === "number") {
        const details = (data as { details?: unknown } | null | undefined)?.details
        const reason = typeof details === "string" ? details : message
        throw new UserError(`${this.connector.name} could not fork the session${reason ? `: ${reason}` : ""}`)
      }
      throw error
    } finally {
      clearTimeout(timer)
    }
  }

  /** Kiro's ids of the messages up to the turn `point` (all by default), to store with the session. */
  messageIds(point?: number): MessageId[] {
    return this.turns.messageIds(point)
  }

  /**
   * Stops the running prompt (ACP `session/cancel`). The agent ends the turn with
   * `stopReason: "cancelled"`; text sent so far stays. Does nothing when no prompt runs.
   */
  async cancel() {
    if (!this.prompting) return false
    if (this.callOff) {
      // Not sent yet: it never is.
      const callOff = this.callOff
      this.callOff = null
      callOff()
      return true
    }
    this.cancelledAt = Date.now()
    await this.connection.agent.notify(acp.methods.agent.session.cancel, {
      sessionId: this.sessionId,
    })
    return true
  }

  /**
   * Stops one subagent's work (ACP `session/cancel` on its session), if the agent allows it;
   * the session's own reply goes on. Returns false when it cannot be stopped.
   */
  async cancelSubagent(id: string) {
    const info = this.subagents.get(id)
    if (!info?.canCancel || info.state !== "running") return false
    await this.connection.agent.notify(acp.methods.agent.session.cancel, { sessionId: id })
    return true
  }

  /** Ends the session: a reply that runs is stopped, and the agent closes it (or its process stops). */
  close() {
    if (this.prompting) void this.cancel().catch(() => {})
    this.ended = true
    this.endPrompt({ stopReason: "cancelled" })
    void this.end()
  }

  /**
   * Closes the session and removes it from the agent's saved sessions (one that never got a
   * prompt). On a shared process the delete follows the close on the same process; otherwise a
   * process of its own deletes it. Returns false if the agent cannot delete sessions.
   */
  async deleteFromAgent() {
    this.close()
    await this.end()
    // A process is started for it: not of a connector that is not allowed.
    if (!this.proc.shareable) return this.ask(() => AgentSession.deleteSaved(this.connector, this.cwd, this.sessionId))
    if (!this.canDelete || !this.proc.alive) return false
    await Promise.race([
      this.connection.agent.request(acp.methods.agent.session.delete, { sessionId: this.sessionId }),
      this.proc.exited,
    ])
    return true
  }
}
