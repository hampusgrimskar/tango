import { useCallback, useEffect, useRef, useState } from "react"

import { token, wsUrl } from "@/lib/api"
import { AUTO_ANSWER } from "@/lib/auto-approve"
import { commitMessageNotice } from "@/lib/commit-message"
import { resetText, type QuotaPool } from "@/lib/quota"
import { applyServerProfiles, profileChangeAnswered, setProfilesSender, type ProfileQuestion, type ProfileState } from "@/lib/profiles"
import { applyServerSettings, getSetting, setSetting, setSettingsSender, useSetting } from "@/lib/settings"

// Mirrors the /ws messages in server/src/agent-socket.ts.
export interface ConnectorInfo {
  id: string
  name: string
  /** The id of the setting that picks one of its agent configs (Kiro "mode", Claude Code "agent"). */
  agentOption?: string
}

// Mirrors Skill in server/src/skills.ts.
export type SkillState = { state: "on" | "own" | "off" } | { state: "via"; folder: string }

export interface Skill {
  name: string
  description: string
  file: string
  inLibrary: boolean
  /** By connector id. */
  connectors: Record<string, SkillState>
}

export interface SkillList {
  skills: Skill[]
  /** Why the last change failed. */
  error?: string
}

export type SkillRequest =
  | { type: "get_skills" }
  | { type: "set_skill"; name: string; connectorId: string; enabled: boolean }
  | { type: "import_skill"; path: string }
  | { type: "adopt_skill"; name: string; connectorId: string }
  | { type: "delete_skill"; name: string }

/** One value of a setting (or a connector). */
export interface Choice {
  id: string
  name: string
  description?: string
}

/** A setting of the session (one picker), labelled by the agent. */
export interface ConfigOption {
  id: string
  /** The agent's label, e.g. "Mode", "Model", "Fast mode". */
  name: string
  description?: string
  /** ACP category: "mode", "model", "thought_level", ... or null. */
  category: string | null
  choices: Choice[]
  currentId: string | null
}

/** What the current session offers, in the agent's order. */
export interface SessionInfo {
  connectorId: string
  /** The agent's id for this conversation. */
  sessionId: string
  options: ConfigOption[]
  /** The agent takes images in prompts. */
  images?: boolean
}

/** The settings an agent's session reported last (the server keeps them for the next start). */
export interface Remembered {
  options: ConfigOption[]
  images: boolean
}

/**
 * Model and effort: changed often, so in the prompt bar, and clear from the value alone. The
 * agent's other settings (Mode, Fast mode, ...) are in the settings dialog and need their name
 * in front of the value ("Auto", "Off").
 */
export const isMainOption = (option: ConfigOption) =>
  option.category === "model" || option.category === "thought_level"

/** "Opus 5.5", "High effort", "Mode: Auto"; null when nothing is selected. */
export function describeOption(option: ConfigOption) {
  const value = option.choices.find((c) => c.id === option.currentId)?.name
  if (!value) return null
  if (option.category === "thought_level") return `${value} effort`
  return isMainOption(option) ? value : `${option.name}: ${value}`
}

/** A project: its sessions start in its root; its folders are open to its agents too. */
export interface Project {
  id: string
  name: string
  /** Absolute; the agent's working folder. One project per root. */
  root: string
  /** More folders the user trusts (absolute). */
  folders: string[]
  /** Tango made the root folder (Tango's files for the project). */
  own?: boolean
  createdAt: string
}

/** One row of the Project view (the server's "project_folders"). */
export interface ProjectFolder {
  /** The project's folder or a linked one. */
  folder: string
  /** Where it is for the session on screen: the folder, or its worktree. */
  path: string
  /** A repository under `folder`, not the folder itself. */
  nested: boolean
  repo: boolean
  branch: string | null
  /** In a linked git worktree. */
  worktree: boolean
  /** `path` is the session's worktree of `folder`: the branch `folder` itself is on. Else null. */
  main: { branch: string | null } | null
}

/** A session started in Tango, of any connector (for the sidebar). */
export interface SavedSession {
  connectorId: string
  id: string
  /** The folder it opens in. */
  cwd: string
  title: string | null
  /** ISO 8601 time of the last turn. */
  updatedAt: string
  /** The opening of its last reply, if known. */
  preview?: string | null
  /** The git branch when its last turn ended (null outside a repository or unknown). */
  branch?: string | null
  /** How full its context window was last, 0–100, if known. */
  contextPercent?: number | null
  /** Live: replying, or waiting for an answer to a permission request (also in the background);
   * "error": its last turn failed. */
  state?: "running" | "waiting" | "error" | null
  /** A turn ended while another session was on screen, and it has not been opened since. */
  unread?: boolean
  /** The user archived it: the sidebar lists it under Archived only. */
  archived?: boolean
  /** A subsession: the session whose agent started it. */
  parent?: string | null
  /** A subsession: ISO 8601 time its parent started it. */
  started?: string | null
  /** While it works: when its reply started (ms since 1970), for "Working · 1m 34s". */
  turnStarted?: number | null
}

/** For a toast: an archived session kept its worktrees (`branch`: they had changes or unpushed commits), or a change of the profiles was refused. */
export interface ServerNotice {
  /** A new one replaces the one before. */
  id: number
  branch?: boolean
  text: string
}
let noticeCount = 0

/** A tool call as the server reports it (server/src/tool-calls.ts). */
export interface ToolCallInfo {
  id: string
  title: string
  kind: string | null
  status: "pending" | "in_progress" | "completed" | "failed"
  command: string | null
  /** What the shell command does, in the agent's words. */
  description: string | null
  /** The agent's name for the tool ("Bash", "Shell"). */
  tool: string | null
  path: string | null
  output: string
  exitCode: number | null
  diffs: Array<{ path: string; oldText: string | null; newText: string }>
  truncated: boolean
}

/** The change a file edit would make, as a diff against the file now (server/src/proposal.ts). */
export interface ProposalInfo {
  path: string
  /** Relative to the working directory when the file is inside it. */
  displayPath: string
  /** The file does not exist yet. */
  isNew: boolean
  /** Unified diff from the first hunk on, with the whole file as context. */
  text: string
  partial: boolean
  added: number
  removed: number
  /** Something to know, e.g. that the text to replace occurs more than once. */
  note: string | null
  /** Why no diff could be made. */
  error: string | null
}

/** A tool call the agent wants to run (from the server's permission_request). */
export interface PermissionInfo {
  id: string
  toolCallId: string
  title: string
  kind: string | null
  command: string | null
  /** For a file edit: the change it would make; shown while the agent waits for the answer. */
  proposal: ProposalInfo | null
  options: Array<{ id: string; name: string; kind: string }>
  /** The MCP server of the tool, when the agent names it (Claude Code). */
  mcpServer: string | null
}

/** An image attached to a message (base64). */
export interface Image {
  mimeType: string
  data: string
}

/** One step of the agent's plan. */
export interface PlanStep {
  content: string
  status: "pending" | "in_progress" | "completed"
}

export interface Usage {
  /** How full the context window is, 0–100. */
  percent: number
  used: number | null
  size: number | null
  cost: { amount: number; currency: string } | null
  /** The model it belongs to, if told. */
  model?: string | null
  /** What fills the context window, if told (Kiro). */
  parts?: Array<{ name: string; tokens: number | null; percent: number }> | null
}

/** A message waiting for the reply to end. */
export interface QueuedMessage {
  id: string
  text: string
  images: Image[]
}

/** A slash command of the agent. */
export interface Command {
  name: string
  description: string
  hint: string | null
}

/** A helper agent the agent started (server/src/acp-session.ts SubagentInfo). */
export interface SubagentInfo {
  id: string
  /** The subagent that started it, for a nested one; null when the session's agent did. */
  parent: string | null
  /** Its task in a few words. */
  title: string | null
  /** Claude Code: the agent type, e.g. "Explore". */
  description: string | null
  state: "running" | "idle" | "requires_action" | "unknown" | (string & {}) | null
  /** When idle: "end_turn", "cancelled", "error", ... */
  stopReason: string | null
  error: string | null
  canCancel: boolean
  /** The latest message its parent sent it, and the latest it sent back. */
  task: string | null
  result: string | null
}

/** A subagent with its own conversation. */
export interface Subagent extends SubagentInfo {
  entries: ChatEntry[]
  /** When it was first seen running and when it stopped (ms); null in a replay. */
  started: number | null
  ended: number | null
}

/** A subagent is working (running, or waiting for an answer). */
export const isSubagentActive = (subagent: SubagentInfo) =>
  subagent.state === "running" || subagent.state === "requires_action"

/** A file that differs from the last commit (server/src/git.ts). */
export interface ChangedFile {
  /** Relative to the repository root. */
  path: string
  /** M modified, A added, D deleted, ? new (untracked), U conflict. */
  status: "M" | "A" | "D" | "?" | "U"
  /** Lines added and removed; null for binary or very large new files. */
  added: number | null
  removed: number | null
  /** Last modification time (ms); null if deleted. */
  mtime: number | null
}

export interface ChangesInfo {
  files: ChangedFile[]
  /** There were more changed files than are listed. */
  truncated: boolean
}

/** A repository of the conversation, with its uncommitted changes (the change chip). */
export interface RepoInfo {
  root: string
  name: string
  branch: string | null
  files: number
  added: number
  removed: number
  truncated: boolean
  /** Its changed files. */
  changes: ChangedFile[]
}

/** A file or folder of the conversation's Bookmarks tab (the server's "bookmarks"). */
export interface Bookmark {
  /** Absolute. */
  path: string
  dir: boolean
  /** The agent added it and the user has not seen the Bookmarks tab since (its tab is amber). */
  new?: boolean
}

/** The answer to openPath: `resolved` is the absolute path, now a bookmark; or an error. */
export interface PathOpened {
  /** As the reply wrote it. */
  path: string
  resolved?: string
  dir: boolean
  error?: string
}

/** The files of the session's folders, for the search palette (the server's "file_list"). */
export interface ProjectFileList {
  /** Files relative to `root` (absolute), with "/"; `dirs`: folders read outside a repository (also empty ones). */
  folders: Array<{ root: string; files: string[]; dirs?: string[] }>
  /** Not all of them: there were more than the server lists. */
  truncated: boolean
  error?: string
}

/** One entry of a folder (the server's "dir_listing"; a bookmarked folder's list). */
export interface DirEntry {
  name: string
  dir: boolean
  /** A symbolic link (to what `dir` says). */
  link?: boolean
}

/** A folder of the project as listed; `error` when it could not be read. */
export interface DirListing {
  path: string
  entries: DirEntry[]
  truncated: boolean
  error?: string
}

/** The text of a file of the project (get_file). */
export interface FileContentInfo {
  path: string
  text: string
  binary: boolean
  truncated: boolean
  /** Modified time on disk in ms; what a save is checked against. */
  mtime: number | null
  error?: string
}

/** The answer to a save of a file (write_file); `n` is new for each answer. */
export interface FileSaveResult {
  n: number
  mtime: number | null
  error?: string
  /** The file changed on disk since the editor read it; nothing was written. */
  conflict?: boolean
}

/** When Tango saw a file change while the agent replied: in which turn (1 = after the first prompt). */
export interface SeenChange {
  turn: number
  /** ms */
  at: number
}

/** The key of a file of a repository in `seenChanges`. */
export const fileKey = (root: string, path: string) => `${root}\u0000${path}`

/** The diff of one changed file, with the whole file as context (unified format). */
export interface FileDiffInfo {
  path: string
  text: string
  binary: boolean
  /** Too large to show the whole file: only a few lines around each change. */
  partial: boolean
  error?: string
}

/** A branch, tag or HEAD pointing at a commit. */
export interface CommitRef {
  name: string
  kind: "head" | "branch" | "remote" | "tag"
}

/** Where a commit sits in the graph: its column and the columns of the lines touching its row. */
export interface GraphRow {
  column: number
  /** Lines coming down from the row above into the dot. */
  top: number[]
  /** Lines running straight through the row. */
  through: number[]
  /** Lines leaving the dot downwards. */
  bottom: number[]
}

/** One commit of the History tab. */
export interface CommitSummary {
  hash: string
  short: string
  author: string
  /** Author date, seconds since 1970. */
  time: number
  subject: string
  parents: string[]
  refs: CommitRef[]
  graph: GraphRow
}

/** The latest commits of the current branch (or why they could not be read). */
export interface LogInfo {
  commits: CommitSummary[]
  /** The number of columns the graph needs. */
  width: number
  /** The branch has more commits than are listed. */
  truncated: boolean
  error?: string
}

/** The files one commit changed. */
export interface CommitFilesInfo {
  hash: string
  files: ChangedFile[]
  truncated: boolean
  /** The commit's full message (subject and body). */
  message: string
  error?: string
}

/** The diff of one file of a commit. */
/** Where fileDiffs keeps the diff of a repository's changed file, and of a commit's file. */
export const workingDiffKey = (repo: string, path: string) => `w\u0000${repo}\u0000${path}`
export const commitDiffKey = (hash: string, path: string) => `c\u0000${hash}\u0000${path}`

export interface CommitDiffInfo extends FileDiffInfo {
  hash: string
}

/** One stash. */
export interface StashInfo {
  index: number
  hash: string
  message: string
  branch: string
  /** Seconds since 1970. */
  time: number
}

/** The stash list (or why it could not be read). */
export interface StashesInfo {
  stashes: StashInfo[]
  error?: string
}

/** What the last stash, apply, pop or drop answered. */
export interface StashResultInfo {
  status: "idle" | "working" | "done" | "error"
  action?: "stash" | "apply" | "pop" | "drop"
  text?: string
  /** Stashes made so far, to start the commit form afresh after each. */
  count: number
}

/** Where creating a branch (from the branch picker) stands. */
export interface BranchCreateInfo {
  status: "idle" | "creating" | "done" | "error"
  /** Why it failed (invalid or taken name, ...). */
  error?: string
  /** Branches created so far, to close the dialog after each. */
  count: number
}

/** Where a commit from the Changes panel stands. */
export interface CommitInfo {
  status: "idle" | "committing" | "done" | "error"
  /** After a commit: its short hash and first line. */
  hash?: string
  subject?: string
  /** Why it failed (a hook, no identity set, ...). */
  error?: string
  /** Commits made so far, to start the panel's form afresh after each. */
  count: number
}

/** Some blocks of changes of a file, to commit without the others (see the server's gitCommit). */
export interface CommitPart {
  path: string
  /** Their positions among the file's blocks (0 = first). */
  blocks: number[]
  total: number
}

/** Where throwing away files' changes from the Changes panel stands. */
export interface DiscardInfo {
  status: "idle" | "working" | "done" | "error"
  /** What was thrown away, or why it failed. */
  files?: string[]
  error?: string
}

type ServerMessage =
  | { type: "hello"; connectors: ConnectorInfo[]; cwd: string; settings?: unknown; profiles: ProfileState | null; profilesError?: string; reattached?: boolean }
  /** The app settings, after a window changed them (lib/settings.ts). */
  | { type: "settings"; settings: unknown }
  /** The profiles, after a window changed them, and the answer to a change made here (lib/profiles.ts). */
  | ({ type: "profiles" } & ProfileState)
  | { type: "profile_saved"; request: number; error?: string; question?: ProfileQuestion }
  /** The conversation has no agent: its project's profile does not allow the connector, or is not there any more. */
  | { type: "session_blocked"; message: string }
  /** A blocked conversation went on with the profile's default model; shown until the next prompt. */
  | { type: "session_continued"; message: string }
  | ({ type: "skills" } & SkillList)
  | ({ type: "session" } & SessionInfo)
  | { type: "sessions"; sessions: SavedSession[] }
  | { type: "projects"; projects: Project[] }
  | { type: "conversation"; sessionId: string | null }
  | { type: "history"; messages: ServerMessage[] }
  | { type: "history_shown" }
  | { type: "history_reset" }
  | { type: "commands"; commands: Command[] }
  | { type: "plan"; entries: PlanStep[] }
  | { type: "queue"; items: QueuedMessage[] }
  | { type: "queued_sent"; text: string; images?: Image[] }
  | { type: "queue_returned"; items: QueuedMessage[] }
  | ({ type: "usage" } & Usage)
  | { type: "cwd"; path: string }
  | { type: "git"; own: boolean; branch: string | null; branches: string[]; remoteBranches?: string[] }
  | { type: "changes"; repo?: string | null; files: ChangedFile[] | null; truncated: boolean }
  | { type: "repos"; repos: RepoInfo[]; selected: string | null; cached?: boolean }
  | { type: "bookmarks"; bookmarks: Bookmark[] }
  | { type: "path_opened"; path: string; resolved?: string; dir?: boolean; error?: string }
  | ({ type: "file_list" } & ProjectFileList)
  | { type: "dir_listing"; path: string; entries?: DirEntry[]; truncated?: boolean; error?: string }
  | { type: "file_content"; path: string; text?: string; binary?: boolean; truncated?: boolean; mtime?: number; error?: string }
  | { type: "file_saved"; path: string; mtime?: number; error?: string; conflict?: boolean }
  | { type: "branch_result"; branch?: string; error?: string }
  | { type: "branches"; repo: string; branches: string[]; remoteBranches: string[] }
  | { type: "worktree_mode"; enabled: boolean }
  | { type: "project_folders"; folder: string; entries: ProjectFolder[] }
  | { type: "worktree_check"; branch: string; problems: string[] }
  | { type: "commit_result"; hash?: string; subject?: string; error?: string }
  | { type: "discard_result"; files?: string[]; error?: string }
  | { type: "stashes"; stashes?: StashInfo[]; error?: string }
  | { type: "stash_result"; action: "stash" | "apply" | "pop" | "drop"; message?: string; error?: string }
  | { type: "log"; commits?: CommitSummary[]; width?: number; truncated?: boolean; error?: string }
  | { type: "commit_files"; hash: string; files?: ChangedFile[]; truncated?: boolean; message?: string; error?: string }
  | { type: "commit_diff"; hash: string; path: string; text?: string; binary?: boolean; partial?: boolean; error?: string }
  | { type: "diff"; path: string; repo?: string; text?: string; binary?: boolean; partial?: boolean; error?: string }
  // `subagent`: the message belongs to that subagent's own conversation.
  | { type: "user_text"; text: string; images?: Image[]; subagent?: string }
  | { type: "user_image"; image: Image; subagent?: string }
  | { type: "agent_text"; text: string; subagent?: string }
  | { type: "agent_thought"; text: string; subagent?: string }
  | ({ type: "tool_call"; subagent?: string } & ToolCallInfo)
  | ({ type: "subagent" } & SubagentInfo)
  | ({ type: "permission_request"; subagent?: string | null } & PermissionInfo)
  | { type: "permission_closed"; id: string }
  | { type: "turn_end"; stopReason: string }
  /** The conversation can be forked after the entry before it (the end of a turn). */
  | { type: "fork_point"; point: number }
  /** The session shown again is still replying. */
  | { type: "turn_start" }
  | { type: "efforts"; connectorId: string; model: string; efforts: Choice[]; error?: string }
  /** The conversation moved to another agent here: a divider (stored with the conversation). */
  | { type: "agent_switched"; connectorId: string; name: string }
  /** After a switch of agent: the session on screen is this one of another connector ("session" follows). */
  /** sessionId null: a new session, which its project's profile gives another connector. */
  | { type: "connector_changed"; connectorId: string; sessionId: string | null }
  /** How a replayed permission request was answered (when a session is shown again). */
  | { type: "permission_answered"; id: string; optionId: string; auto?: boolean }
  /** connectorId: that connector could not start. */
  | { type: "error"; message: string; connectorId?: string; resetsAt?: string }
  | { type: "quota"; connectorId: string; pools: QuotaPool[] }
  | { type: "models"; agents: Record<string, ChoiceList> }
  /** Each agent's settings as its session last reported them, by connector id. */
  | { type: "remembered"; connectors: Record<string, Remembered> }
  /** After "conversation" of a saved session: its settings, before its agent has loaded it. */
  | { type: "session_settings"; connectorId: string; sessionId: string | null; settings: Remembered | null }
  | { type: "agents"; agents: Record<string, ChoiceList> }
  | { type: "lists_refreshed"; connectorId: string; error?: string }

/**
 * The values of one setting of an agent (its models, or its global agent configs) when Tango last
 * asked it (server/src/model-cache.ts).
 */
export interface ChoiceList {
  choices: Choice[]
  /** ISO 8601 time. */
  updatedAt: string
}

/** Where asking an agent for its models and agents stands (the settings' Refresh buttons). */
export type ListRefresh = { status: "working" } | { status: "error"; error: string }

export interface SubsessionReport {
  id: string
  connectorId: string
  title: string
  status: "done" | "stopped" | "failed" | "closed"
  /** The user wrote in the subsession while it worked. */
  userJoined: boolean
}

export type ChatEntry = (
  | {
      role: "user"
      text: string
      images?: Image[]
      /** An answer picked in a choices card or typed in an input card (lib/reply-blocks.ts): shown on the card, not as a message. */
      choice?: boolean
    }
  | { role: "agent"; text: string }
  /**
   * The model's reasoning. `started` / `updated`: when its first and last chunk came (ms), to
   * say how long it thought; null when replayed from a saved session.
   */
  | { role: "thought"; text: string; started: number | null; updated: number | null }
  /** `answer`: name of the chosen option; "withdrawn" when the agent no longer waits. */
  | { role: "permission"; request: PermissionInfo; answer: string | null }
  /** A tool call; its permission request (if any) is shown inside it. */
  | {
      role: "tool"
      call: ToolCallInfo
      permission: { request: PermissionInfo; answer: string | null } | null
      /**
       * When the call was first seen and when it stopped running (ms), for the time a group of
       * calls shows; null when replayed from a saved session (and `ended` while it runs).
       */
      started: number | null
      ended: number | null
    }
  /** A subagent started here; its state and conversation are in `subagents` under this id. */
  | { role: "subagent"; id: string }
  | { role: "notice"; text: string }
  /** How a subsession of this session ended, with its last reply. */
  | ({ role: "report"; text: string } & SubsessionReport)
  /** The conversation went on with another agent from here. */
  | { role: "switch"; connectorId: string; name: string }
  | { role: "error"; text: string }
) & {
  /** The last entry of a turn the conversation can be forked after (the server's fork point). */
  forkPoint?: number
}

export type Status = "connecting" | "connected" | "offline" | "no token"

/**
 * The notes the server puts before a prompt: after a session moved to another folder (older ones), and after
 * the user committed from the Changes panel (folderNote and commitNote in
 * server/src/agent-socket.ts); hidden when the history is replayed.
 */
// my-code-context: the tag before the rename to Tango, still in older sessions.
const FOLDER_NOTE = /^(?:<(tango|my-code)-context>[\s\S]*?<\/\1-context>\s*)+/
/** The title note put after the user's text (titleNote in server/src/agent-socket.ts). */
const TRAILING_NOTE = /\s*<(tango|my-code)-context>(?:(?!<(?:tango|my-code)-context>)[\s\S])*?<\/\1-context>\s*$/

/**
 * Put before an answer picked in a choices card, so a replayed history still tells it from a typed
 * message (the agent reads it too).
 */
const CHOICE_ANSWER = "<tango-context>The user picked this answer with a button.</tango-context>\n\n"
/** The same for a value typed in the field of an input block (lib/reply-blocks.ts). */
const INPUT_ANSWER = "<tango-context>The user typed this answer in the field you asked for.</tango-context>\n\n"

/** Interactive replies are on until the user turns them off (lib/reply-blocks.ts). */
const choicesOn = () => getSetting("interactiveReplies") ?? true

function withoutKey<T>(record: Record<string, T>, key: string) {
  if (!(key in record)) return record
  const copy = { ...record }
  delete copy[key]
  return copy
}

/** Sets the answer of an unanswered permission request, wherever it is shown. */
function setPermissionAnswer(
  entries: ChatEntry[],
  id: string,
  answerFor: (request: PermissionInfo) => string
): ChatEntry[] {
  return entries.map((entry) => {
    if (entry.role === "permission" && entry.request.id === id && !entry.answer) {
      return { ...entry, answer: answerFor(entry.request) }
    }
    if (entry.role === "tool" && entry.permission?.request.id === id && !entry.permission.answer) {
      const request = entry.permission.request
      return { ...entry, permission: { request, answer: answerFor(request) } }
    }
    return entry
  })
}

/** True while the agent waits for the user to answer a permission request. */
export function isWaitingForAnswer(entries: ChatEntry[]) {
  return entries.some(
    (e) =>
      (e.role === "permission" && e.answer === null) ||
      (e.role === "tool" && e.permission !== null && e.permission.answer === null)
  )
}

/** A subagent waits for the user (asked itself, or a permission request in its conversation). */
export const subagentWaiting = (subagent: Subagent) =>
  subagent.state === "requires_action" || isWaitingForAnswer(subagent.entries)

// How each message changes a conversation (the session's own, or a subagent's).

/** The note that brings a subsession's report (reportNote in server/src/subsessions.ts). */
const REPORT_NOTE = /<tango-context>Subsession report (\{.*\})\n([\s\S]*?)\n<\/tango-context>\s*/g

/** Takes the reports out of a user message chunk: each is an entry of its own. */
function addReports(entries: ChatEntry[], chunk: string): { entries: ChatEntry[]; rest: string } {
  const reports: ChatEntry[] = []
  const rest = chunk.replace(REPORT_NOTE, (note, header: string, text: string) => {
    try {
      reports.push({ ...(JSON.parse(header) as SubsessionReport), role: "report", text })
      return ""
    } catch {
      return note
    }
  })
  return { entries: reports.length ? [...entries, ...reports] : entries, rest }
}

/** A user message chunk (replays): appended to the user entry before it. */
function addUserText(before: ChatEntry[], sent: string): ChatEntry[] {
  const { entries, rest: chunk } = addReports(before, sent)
  // Only reports and notes: no message of the user.
  if (entries !== before && !chunk.replace(FOLDER_NOTE, "").replace(TRAILING_NOTE, "").trim()) return entries
  const last = entries.at(-1)
  const notes = chunk.match(FOLDER_NOTE)?.[0]
  const answer = notes?.replace(/my-code-context>/g, "tango-context>")
  const choice = answer?.includes(CHOICE_ANSWER.trim()) || answer?.includes(INPUT_ANSWER.trim()) ? { choice: true } : {}
  if (last?.role === "user") {
    const text = (last.text + chunk).replace(FOLDER_NOTE, "").replace(TRAILING_NOTE, "")
    const notice = commitMessageNotice(text)
    return [...entries.slice(0, -1), notice ? { role: "notice", text: notice } : { ...last, text, ...choice }]
  }
  const text = chunk.replace(FOLDER_NOTE, "").replace(TRAILING_NOTE, "")
  const notice = commitMessageNotice(text)
  return [...entries, notice ? { role: "notice", text: notice } : { role: "user", text, ...choice }]
}

/** An image of a replayed user message. */
function addUserImage(entries: ChatEntry[], image: Image): ChatEntry[] {
  const last = entries.at(-1)
  if (last?.role === "user") {
    return [...entries.slice(0, -1), { ...last, images: [...(last.images ?? []), image] }]
  }
  return [...entries, { role: "user", text: "", images: [image] }]
}

/** A reply chunk: appended to the reply before it. */
function addAgentText(entries: ChatEntry[], text: string): ChatEntry[] {
  const last = entries.at(-1)
  if (last?.role === "agent") return [...entries.slice(0, -1), { ...last, text: last.text + text }]
  return [...entries, { role: "agent", text }]
}

/** A reasoning chunk; `now` times it (null in a replay). */
function addThought(entries: ChatEntry[], text: string, now: number | null): ChatEntry[] {
  const last = entries.at(-1)
  if (last?.role === "thought") {
    return [...entries.slice(0, -1), { ...last, text: last.text + text, updated: now }]
  }
  return [...entries, { role: "thought", text, started: now, updated: now }]
}

/** `now`: the time of this update (ms), null while a history replays. */
function upsertToolCall(entries: ChatEntry[], call: ToolCallInfo, now: number | null): ChatEntry[] {
  const running = call.status === "pending" || call.status === "in_progress"
  const index = entries.findIndex((e) => e.role === "tool" && e.call.id === call.id)
  if (index === -1) {
    return [...entries, { role: "tool", call, permission: null, started: now, ended: running ? null : now }]
  }
  return entries.map((e, i) =>
    i === index && e.role === "tool"
      ? { ...e, call, ended: running ? null : (e.ended ?? (e.started === null ? null : now)) }
      : e
  )
}

/** Shown inside the tool call it is about; on its own if that is unknown. */
function addPermission(entries: ChatEntry[], request: PermissionInfo): ChatEntry[] {
  const index = entries.findIndex((e) => e.role === "tool" && e.call.id === request.toolCallId)
  if (index === -1) return [...entries, { role: "permission", request, answer: null }]
  return entries.map((e, i) =>
    i === index && e.role === "tool" ? { ...e, permission: { request, answer: null } } : e
  )
}

/** Applies `change` to the conversation of every subagent. */
function inSubagents(
  subagents: Record<string, Subagent>,
  change: (entries: ChatEntry[]) => ChatEntry[]
) {
  return Object.fromEntries(
    Object.entries(subagents).map(([id, subagent]) => [id, { ...subagent, entries: change(subagent.entries) }])
  )
}

/** Waits between attempts to reconnect: doubled each time, up to the maximum. */
const RETRY_MS = 500
const RETRY_MAX_MS = 5000

/** This tab's id, the same after a reload: the server gives it its working sessions back. */
function pageId() {
  let id = sessionStorage.getItem("tango.page")
  if (!id) sessionStorage.setItem("tango.page", (id = crypto.randomUUID()))
  return id
}

const CUT_OFF_NOTICE = "The connection was lost while the agent was replying; the reply was cut off."

/** One WebSocket to the backend = one conversation at a time (new or opened from `sessions`). */
export function useAgent() {
  const socketRef = useRef<WebSocket | null>(null)
  const [status, setStatus] = useState<Status>(token ? "connecting" : "no token")
  const [connectors, setConnectors] = useState<ConnectorInfo[]>([])
  const [connectorId, setConnectorId] = useState<string | null>(null)
  const connectorIdRef = useRef<string | null>(null)
  /** Settings of the session for the selected connector; null while it starts. */
  const [session, setSession] = useState<SessionInfo | null>(null)
  /** The id of the session on screen, known before its agent has loaded it (then `session` is null); null: a new one without a session yet. */
  const [shownSessionId, setShownSessionId] = useState<string | null>(null)
  /**
   * The settings each agent's session reported last, by connector id (the server keeps them): the
   * pickers show them while a new session starts, and a change made meanwhile reaches the new
   * session in order (the server handles messages in turn).
   */
  const [remembered, setRemembered] = useState<Record<string, Remembered>>({})
  /**
   * While a saved session loads: its own settings as Tango last saw them (null: none are known).
   * For a new session: what the server expects it to start with. undefined when none is loading.
   * The agent's own come with the "session" message.
   */
  const [savedSettings, setSavedSettings] = useState<Remembered | null | undefined>(undefined)
  /**
   * While the conversation moves to another connector: that connector and its stored settings, with
   * the model that was picked. The pickers show them at once; the new agent's own come with "session".
   */
  const [switchingTo, setSwitchingTo] = useState<{ connectorId: string; settings: Remembered } | null>(null)
  const switchingRef = useRef(switchingTo)
  useEffect(() => {
    switchingRef.current = switchingTo
  }, [switchingTo])
  /**
   * The server has a session for the selected connector (it then restarts it after a folder
   * change). False after a connector failed to start: a folder change then brings no session.
   */
  const hasSessionRef = useRef(false)
  /** The models whose effort levels were asked for (requestEfforts). */
  const askedEfforts = useRef(new Set<string>())
  /** Waiting for the server to start a session or apply a change. */
  const [pending, setPending] = useState(false)
  /** A saved session is being opened: its history follows (the conversation is not new). */
  /** The saved session on screen that has no agent, because its project's profile does not allow it. */
  const [blockedSessionId, setBlockedSessionId] = useState<string | null>(null)
  /** Why the server starts no agent here (also for a new session); null when it does. */
  const [blockedReason, setBlockedReason] = useState<string | null>(null)
  /** Why a blocked conversation went on with another agent by itself; until the next prompt or session. */
  const [continuedNote, setContinuedNote] = useState<string | null>(null)
  const [opening, setOpening] = useState(false)
  /** Why a connector could not start, by connector id; cleared when it starts. */
  const [startErrors, setStartErrors] = useState<Record<string, string>>({})
  /** New sessions start in new git worktrees of the project's repositories (the server's choice, per connection). */
  const [worktreeMode, setWorktreeMode] = useState(false)
  /** The server's latest word on a session's worktrees (after an archive, or a removal), for a toast. */
  const [serverNotice, setServerNotice] = useState<ServerNotice | null>(null)
  /** The agent's working directory, as reported by the server. */
  const [cwd, setCwdState] = useState<string | null>(null)
  // Whether prompts tell the agent about the blocks that show as buttons, fields and a title
  // (server: choicesNote), and the user's rules for approving permission requests without asking
  // (the server applies them). Both are app settings (lib/settings.ts).
  const choices = useSetting("interactiveReplies") ?? true
  /** Git branch of the working directory (short hash when detached); null outside a repo. */
  const [gitBranch, setGitBranch] = useState<string | null>(null)
  /** Local branches of the repository, to switch to. */
  const [gitBranches, setGitBranches] = useState<string[]>([])
  /** Remote branches without a local one ("origin/feat"). */
  const [gitRemoteBranches, setGitRemoteBranches] = useState<string[]>([])
  const [entries, setEntries] = useState<ChatEntry[]>([])
  const [commands, setCommands] = useState<Command[]>([])
  const [plan, setPlan] = useState<PlanStep[]>([])
  const [usage, setUsage] = useState<Usage | null>(null)
  /** The plan's limits of the agent that last reported them (they belong to the account). */
  const [quota, setQuota] = useState<{ connectorId: string; pools: QuotaPool[] } | null>(null)
  /** Every agent's model list and its global agent configs, as it last reported them (settings). */
  const [models, setModels] = useState<Record<string, ChoiceList>>({})
  const [agentLists, setAgentLists] = useState<Record<string, ChoiceList>>({})
  /** Refreshes of those lists that run or failed, by connector id. */
  const [skills, setSkills] = useState<SkillList | null>(null)
  /** Effort levels by "connector\nmodel" (get_efforts). */
  const [efforts, setEfforts] = useState<Record<string, Choice[]>>({})
  const [listRefresh, setListRefresh] = useState<Record<string, ListRefresh>>({})
  const [queue, setQueue] = useState<QueuedMessage[]>([])
  /** Queued messages that were not sent, for the prompt box; `count` marks each new return. */
  const [returned, setReturned] = useState<{ items: QueuedMessage[]; count: number }>({ items: [], count: 0 })
  /** The subagents of this conversation, by id (each card in `entries` names one). */
  const [subagents, setSubagents] = useState<Record<string, Subagent>>({})
  /** The sessions started in Tango, of all connectors, newest first. */
  const [sessions, setSessions] = useState<SavedSession[]>([])
  /** The projects (server: project-store.ts), oldest first. */
  const [projects, setProjects] = useState<Project[]>([])
  const [running, setRunning] = useState(false)
  /** For the socket handler below, which outlives renders. */
  const runningRef = useRef(false)
  useEffect(() => {
    runningRef.current = running
  }, [running])
  useEffect(() => {
    turnsRef.current = entries.filter((entry) => entry.role === "user").length
  }, [entries])
  /** The changed files of the repository (null outside a repo, or not known yet). */
  const [changes, setChanges] = useState<ChangesInfo | null>(null)
  const changesRef = useRef<string | null>(null)
  /** The repository `changes` is of (the Git panel starts afresh when it changes). */
  const [changesRepo, setChangesRepo] = useState<string | null>(null)
  const changesRepoRef = useRef<string | null>(null)
  /** The repositories of the conversation and the one the Git panel shows. */
  const [repos, setRepos] = useState<RepoInfo[]>([])
  const [projectFolderList, setProjectFolderList] = useState<{ folder: string; entries: ProjectFolder[] } | null>(null)
  const [selectedRepo, setSelectedRepo] = useState<string | null>(null)
  /** The branch is the one of the repository the folder itself is in. */
  const [gitOwn, setGitOwn] = useState(false)
  // By repository root, asked for when its branches are opened in the list of repositories.
  const [repoBranches, setRepoBranches] = useState<Record<string, { branches: string[]; remoteBranches: string[] }>>({})
  /** The conversation's Bookmarks tab. */
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([])
  /** The files of the session's folders, asked for when the search palette opens; null until they come. */
  const [fileList, setFileList] = useState<ProjectFileList | null>(null)
  const [fileContents, setFileContents] = useState<Record<string, FileContentInfo>>({})
  /** The last answer to a save, per file. */
  const [fileSaves, setFileSaves] = useState<Record<string, FileSaveResult>>({})
  const fileSaveCount = useRef(0)
  /** Who is told of each answer to openPath (the app opens it). */
  const pathOpenedHandler = useRef<((result: PathOpened) => void) | null>(null)
  /** The text of each save sent and not answered yet, to keep fileContents in step when it succeeds. */
  const savesSent = useRef<Map<string, string>>(new Map())
  /** The folders of the project listed so far (bookmarked folders), by path. */
  const [dirListings, setDirListings] = useState<Record<string, DirListing>>({})
  /** Files Tango saw change while the agent replied (shell commands too), by fileKey. */
  const [seenChanges, setSeenChanges] = useState<Record<string, SeenChange>>({})
  /** Each file's state in the last "repos" message, to tell which changed. */
  const repoSignatures = useRef<Map<string, string> | null>(null)
  /** The number of prompts in the conversation (the turn a change belongs to). */
  const turnsRef = useRef(0)
  /** When each file last changed (ms), for files that changed while they were on screen. */
  const [touched, setTouched] = useState<Record<string, number>>({})
  const [commit, setCommit] = useState<CommitInfo>({ status: "idle", count: 0 })
  const [discard, setDiscard] = useState<DiscardInfo>({ status: "idle" })
  /** The diff of the file last asked for. */
  const [diff, setDiff] = useState<FileDiffInfo | null>(null)
  const [branchCreate, setBranchCreate] = useState<BranchCreateInfo>({ status: "idle", count: 0 })
  const [stashes, setStashes] = useState<StashesInfo | null>(null)
  const [stashResult, setStashResult] = useState<StashResultInfo>({ status: "idle", count: 0 })
  /** The History tab: the commit list, the files of the commit last opened and its file diff. */
  const [log, setLog] = useState<LogInfo | null>(null)
  const [commitFilesInfo, setCommitFilesInfo] = useState<CommitFilesInfo | null>(null)
  const [commitDiff, setCommitDiff] = useState<CommitDiffInfo | null>(null)
  /** The diffs asked for by a diff tab, by diffKey: of a repository's changed file, or of a commit's file. */
  const [fileDiffs, setFileDiffs] = useState<Record<string, FileDiffInfo>>({})
  /** Counts the conversations (new or opened), to start the changes panel afresh in each. */
  const [conversation, setConversation] = useState(0)
  /** The agent changed files during a reply, in this conversation: the panel may open by itself. */
  const [changesSeen, setChangesSeen] = useState(false)
  /** Stop was clicked; waiting for the agent to end the turn. */
  const [stopping, setStopping] = useState(false)

  const post = (message: object) => {
    const socket = socketRef.current
    if (!socket || socket.readyState !== WebSocket.OPEN) return false
    socket.send(JSON.stringify(message))
    return true
  }

  /** Makes the connector the selected one (and the one the next conversation starts with). */
  const chooseConnector = (id: string) => {
    connectorIdRef.current = id
    hasSessionRef.current = false
    setConnectorId(id)
    setSession(null)
    setSetting("lastConnector", id)
    setStartErrors((prev) => withoutKey(prev, id))
  }

  /** Selects a connector and starts its session, so its models and settings are known. */
  const selectConnector = useCallback((id: string) => {
    chooseConnector(id)
    if (post({ type: "start", connectorId: id })) setPending(true)
  }, [])

  useEffect(() => {
    if (!token) return
    let socket: WebSocket
    let retry: ReturnType<typeof setTimeout> | undefined
    let delay = RETRY_MS
    let disposed = false
    // What was on screen, to bring it back after the connection is lost.
    type Open = { connectorId: string; sessionId: string }
    let current: Open | null = null
    let saved: SavedSession[] = []
    let folder: string | null = null
    let connected = false
    let resume: { session: Open | null; cwd: string | null; cutOff: boolean } | null = null
    /** What waited when the connection was lost: still the server's, if it kept the session. */
    let waited: QueuedMessage[] = []
    /** Say after the reopened history that the reply was cut off. */
    let sayCutOff = false
    /** The subagents of the conversation on screen that already have a card. */
    const knownSubagents = new Set<string>()
    /** Changes the session's conversation, or the subagent's when `subagent` is set. */
    const change = (subagent: string | undefined, update: (entries: ChatEntry[]) => ChatEntry[]) => {
      if (!subagent) {
        setEntries(update)
        return
      }
      setSubagents((prev) => {
        const known = prev[subagent]
        return known ? { ...prev, [subagent]: { ...known, entries: update(known.entries) } } : prev
      })
    }
    const onMessage = (event: MessageEvent<string>) => handle(JSON.parse(event.data) as ServerMessage)
    function handle(message: ServerMessage) {
      switch (message.type) {
        case "history":
          // A stored conversation in one message: applied together, so it renders once.
          for (const item of message.messages) handle(item)
          break
        case "hello": {
          // The settings of settings.json first: the agent to start with is one of them.
          applyServerSettings(message.settings, true)
          post({ type: "set_choices", enabled: choicesOn() })
          applyServerProfiles(message.profiles, true, message.profilesError)
          setConnectors(message.connectors)
          setCwdState(message.cwd)
          // A new connection starts without worktrees.
          setWorktreeMode(false)
          folder = message.cwd
          const before = resume
          resume = null
          // A server that did not keep the session lost what waited: back to the prompt box.
          const lost = waited
          waited = []
          if (lost.length && !message.reattached) {
            setReturned((prev) => ({ items: lost, count: prev.count + 1 }))
          }
          // A saved session on screen is opened again (its history is sent, in its folder).
          if (before?.session) {
            const { connectorId, sessionId } = before.session
            // A server that kept the session still has it replying.
            sayCutOff = before.cutOff && !message.reattached
            chooseConnector(connectorId)
            setPending(true)
            post({ type: "open_session", connectorId, sessionId })
            break
          }
          if (before) {
            // Nothing saved to show again: a new conversation, in the folder chosen before.
            setEntries([])
            setSubagents({})
            knownSubagents.clear()
            if (before.cwd && before.cwd !== message.cwd) post({ type: "set_cwd", path: before.cwd })
          }
          // The server starts it with the model of the project's profile ("connector_changed").
          hasSessionRef.current = false
          setSession(null)
          setSavedSettings(null)
          if (post({ type: "start" })) setPending(true)
          break
        }
        case "session": {
          // Ignore a late reply for a connector that is no longer selected.
          if (message.connectorId !== connectorIdRef.current) break
          const { connectorId, sessionId, options, images } = message
          hasSessionRef.current = true
          current = { connectorId, sessionId }
          if (sayCutOff) {
            sayCutOff = false
            setEntries((prev) => [...prev, { role: "notice", text: CUT_OFF_NOTICE }])
          }
          setSession({ connectorId, sessionId, options, images })
          setBlockedReason(null)
          setShownSessionId(sessionId)
          setSavedSettings(undefined)
          setSwitchingTo((prev) => (prev?.connectorId === connectorId ? null : prev))
          setPending(false)
          setOpening(false)
          setStartErrors((prev) => withoutKey(prev, connectorId))
          break
        }
        case "git":
          setGitOwn(message.own)
          setGitBranch(message.branch)
          setGitBranches(message.branches)
          setGitRemoteBranches(message.remoteBranches ?? [])
          break
        case "changes": {
          const { files, truncated } = message
          const repo = message.repo ?? null
          if (repo !== changesRepoRef.current) {
            // Another repository: nothing of the last one's applies (no flashes, no diffs).
            changesRepoRef.current = repo
            setChangesRepo(repo)
            changesRef.current = null
            setTouched({})
            setDiff(null)
            setLog(null)
            setStashes(null)
            setCommitFilesInfo(null)
            setCommitDiff(null)
          }
          if (!files) {
            changesRef.current = null
            setChanges(null)
            setTouched({})
            break
          }
          // Which files changed since the last report (not at the first one).
          const signatures = new Map(files.map((file) => [file.path, `${file.status}:${file.mtime}`]))
          const previous = changesRef.current
          if (previous !== null) {
            const before = new Map<string, string>(JSON.parse(previous))
            const changed = files.filter((file) => before.get(file.path) !== signatures.get(file.path))
            if (changed.length > 0) {
              const now = Date.now()
              setTouched((prev) => ({ ...prev, ...Object.fromEntries(changed.map((file) => [file.path, now])) }))
              if (runningRef.current) setChangesSeen(true)
            }
          }
          changesRef.current = JSON.stringify([...signatures])
          setChanges({ files, truncated })
          break
        }
        case "repos": {
          setRepos(message.repos)
          setSelectedRepo(message.selected)
          // Old: what differs in git's answer did not change just now.
          if (message.cached) break
          // Which files changed since the last report, while a reply ran: that turn changed them.
          const signatures = new Map<string, string>()
          for (const repo of message.repos) {
            for (const file of repo.changes) signatures.set(fileKey(repo.root, file.path), `${file.status}:${file.mtime}`)
          }
          const previous = repoSignatures.current
          repoSignatures.current = signatures
          if (previous && runningRef.current) {
            const changed = [...signatures].filter(([key, signature]) => previous.get(key) !== signature).map(([key]) => key)
            if (changed.length > 0) {
              const seen = { turn: turnsRef.current, at: Date.now() }
              setSeenChanges((prev) => ({ ...prev, ...Object.fromEntries(changed.map((key) => [key, seen])) }))
              setChangesSeen(true)
            }
          }
          break
        }
        case "project_folders":
          setProjectFolderList({ folder: message.folder, entries: message.entries })
          break
        case "worktree_mode":
          setWorktreeMode(message.enabled)
          break
        case "worktree_check":
          setServerNotice({
            id: ++noticeCount,
            branch: true,
            text: `Kept the worktrees of ${message.branch}: ${message.problems.join(", ")}`,
          })
          break
        case "branches":
          setRepoBranches((prev) => ({ ...prev, [message.repo]: { branches: message.branches, remoteBranches: message.remoteBranches } }))
          break
        case "branch_result":
          setBranchCreate((prev) =>
            message.error
              ? { status: "error", error: message.error, count: prev.count }
              : { status: "done", count: prev.count + 1 }
          )
          break
        case "commit_result":
          setCommit((prev) =>
            message.error
              ? { status: "error", error: message.error, count: prev.count }
              : { status: "done", hash: message.hash, subject: message.subject, count: prev.count + 1 }
          )
          break
        case "discard_result":
          setDiscard(
            message.error ? { status: "error", error: message.error } : { status: "done", files: message.files ?? [] }
          )
          break
        case "stashes":
          setStashes({ stashes: message.stashes ?? [], error: message.error })
          break
        case "stash_result":
          setStashResult((prev) =>
            message.error
              ? { status: "error", action: message.action, text: message.error, count: prev.count }
              : {
                  status: "done",
                  action: message.action,
                  text: message.message,
                  count: prev.count + (message.action === "stash" ? 1 : 0),
                }
          )
          break
        case "log":
          setLog({ commits: message.commits ?? [], width: message.width ?? 0, truncated: message.truncated ?? false, error: message.error })
          break
        case "commit_files":
          setCommitFilesInfo({
            hash: message.hash,
            files: message.files ?? [],
            truncated: message.truncated ?? false,
            message: message.message ?? "",
            error: message.error,
          })
          break
        case "commit_diff": {
          const info = {
            hash: message.hash,
            path: message.path,
            text: message.text ?? "",
            binary: message.binary ?? false,
            partial: message.partial ?? false,
            error: message.error,
          }
          setCommitDiff(info)
          setFileDiffs((prev) => ({ ...prev, [commitDiffKey(message.hash, message.path)]: info }))
          break
        }
        case "bookmarks":
          setBookmarks(message.bookmarks)
          break
        case "path_opened":
          pathOpenedHandler.current?.({ path: message.path, resolved: message.resolved, dir: message.dir ?? false, error: message.error })
          break
        case "file_list":
          setFileList({ folders: message.folders, truncated: message.truncated, error: message.error })
          break
        case "dir_listing":
          setDirListings((prev) => {
            const listing = {
              path: message.path,
              entries: message.entries ?? [],
              truncated: message.truncated ?? false,
              error: message.error,
            }
            // A folder is sent again after every change nearby and when the window gets the focus: an unchanged one changes nothing.
            if (prev[message.path] && JSON.stringify(prev[message.path]) === JSON.stringify(listing)) return prev
            return { ...prev, [message.path]: listing }
          })
          break
        case "file_content":
          setFileContents((prev) => {
            const content = {
              path: message.path,
              text: message.text ?? "",
              binary: message.binary ?? false,
              truncated: message.truncated ?? false,
              mtime: message.mtime ?? null,
              error: message.error,
            }
            // The server sends an open file again after each change nearby: the same text changes nothing.
            const old = prev[message.path]
            if (old && old.text === content.text && old.mtime === content.mtime && old.binary === content.binary && old.truncated === content.truncated && old.error === content.error) return prev
            return { ...prev, [message.path]: content }
          })
          break
        case "file_saved": {
          const sent = savesSent.current.get(message.path)
          savesSent.current.delete(message.path)
          // The saved text is what the disk has now; after a conflict the text is out of date.
          if (message.conflict) {
            setFileContents((prev) => {
              if (!(message.path in prev)) return prev
              const rest = { ...prev }
              delete rest[message.path]
              return rest
            })
          } else if (!message.error && sent !== undefined) {
            setFileContents((prev) => ({
              ...prev,
              [message.path]: { path: message.path, text: sent, binary: false, truncated: false, mtime: message.mtime ?? null },
            }))
          }
          fileSaveCount.current += 1
          setFileSaves((prev) => ({
            ...prev,
            [message.path]: {
              n: fileSaveCount.current,
              mtime: message.mtime ?? null,
              error: message.error,
              conflict: message.conflict,
            },
          }))
          break
        }
        case "diff": {
          const info = {
            path: message.path,
            text: message.text ?? "",
            binary: message.binary ?? false,
            partial: message.partial ?? false,
            error: message.error,
          }
          // One asked for with its repository is a diff tab's; one without, the Git panel's.
          if (message.repo) setFileDiffs((prev) => ({ ...prev, [workingDiffKey(message.repo!, message.path)]: info }))
          else setDiff(info)
          break
        }
        case "sessions":
          saved = message.sessions
          setSessions(message.sessions)
          break
        case "projects":
          setProjects(message.projects)
          break
        case "conversation":
          // A new or opened session follows; an opened one replays its history first.
          current =
            message.sessionId && connectorIdRef.current
              ? { connectorId: connectorIdRef.current, sessionId: message.sessionId }
              : null
          setSession(null)
          setShownSessionId(message.sessionId ?? null)
          setBlockedSessionId(null)
          setBlockedReason(null)
          setContinuedNote(null)
          // The folders of the one that follows come with it: it may have other worktrees.
          setProjectFolderList(null)
          // What it starts with follows ("session_settings").
          setSavedSettings(null)
          setPending(true)
          setOpening(message.sessionId !== null)
          setEntries([])
          setSubagents({})
          knownSubagents.clear()
          setCommands([])
          setPlan([])
          setUsage(null)
          setQueue([])
          setConversation((n) => n + 1)
          setChangesSeen(false)
          setSeenChanges({})
          setBookmarks([])
          setFileList(null)
          setFileContents({})
          setFileSaves({})
          setDirListings({})
          repoSignatures.current = null
          // The session left may still be replying, in the background: that is not this one.
          setRunning(false)
          setStopping(false)
          break
        case "agent_switched":
          setEntries((prev) => [...prev, { role: "switch", connectorId: message.connectorId, name: message.name }])
          break
        case "connector_changed":
          // The same conversation with another agent: its entries stay, what belonged to the
          // old agent's session does not.
          // The old session's options stay until the new one's come: what is open and the title stay.
          connectorIdRef.current = message.connectorId
          hasSessionRef.current = false
          setConnectorId(message.connectorId)
          if (message.sessionId !== null) setSetting("lastConnector", message.connectorId)
          setStartErrors((prev) => withoutKey(prev, message.connectorId))
          current = message.sessionId === null ? null : { connectorId: message.connectorId, sessionId: message.sessionId }
          setPending(true)
          setUsage(null)
          setPlan([])
          setCommands([])
          break
        case "history_shown":
          // An opened session's stored copy is on screen; its agent goes on starting meanwhile.
          setOpening(false)
          break
        case "history_reset":
          // The agent's history differs from the copy shown (the session was used elsewhere):
          // it replaces the copy, which replays out of sight like an opened session's history.
          setEntries([])
          setSubagents({})
          knownSubagents.clear()
          setOpening(true)
          break
        case "cwd":
          // The session restarts in the new folder (the same one, or a new one after a
          // "conversation" message).
          setCwdState(message.path)
          folder = message.path
          setProjectFolderList(null)
          // The last folder's; this one's follow ("git", "repos").
          setGitBranch(null)
          setRepos([])
          setSelectedRepo(null)
          setFileList(null)
          setFileContents({})
          setFileSaves({})
          setDirListings({})
          repoSignatures.current = null
          // Another repository: its changes are reported next.
          changesRef.current = null
          setTouched({})
          setDiff(null)
          setLog(null)
          setStashes(null)
          setCommitFilesInfo(null)
          setCommitDiff(null)
          if (hasSessionRef.current) {
            setSession(null)
            setPending(true)
          }
          break
        case "commands":
          setCommands(message.commands)
          break
        case "plan":
          setPlan(message.entries)
          break
        case "queue":
          setQueue(message.items)
          break
        case "queued_sent": {
          const notice = commitMessageNotice(message.text)
          const attached = message.images ? { images: message.images } : {}
          setEntries((prev) => [
            ...prev,
            notice
              ? { role: "notice", text: notice }
              : { role: "user", text: message.text, ...attached },
          ])
          setRunning(true)
          break
        }
        case "queue_returned":
          setReturned((prev) => ({ items: message.items, count: prev.count + 1 }))
          break
        case "usage":
          setUsage({
            percent: message.percent,
            used: message.used,
            size: message.size,
            cost: message.cost,
            model: message.model ?? null,
            parts: message.parts ?? null,
          })
          break
        case "user_text":
          // Chunks of one replayed message are appended to the same entry.
          change(message.subagent, (prev) => {
            const next = addUserText(prev, message.text)
            return (message.images ?? []).reduce(addUserImage, next)
          })
          break
        case "user_image":
          change(message.subagent, (prev) => addUserImage(prev, message.image))
          break
        case "agent_text":
          // Chunks of one reply are appended to the same entry.
          change(message.subagent, (prev) => addAgentText(prev, message.text))
          break
        case "agent_thought": {
          // Chunks of one stretch of reasoning are appended to the same entry. Timed only while
          // a reply runs (a replay comes all at once).
          const now = runningRef.current ? Date.now() : null
          change(message.subagent, (prev) => addThought(prev, message.text, now))
          break
        }
        case "tool_call": {
          const { id, title, kind, status, command, description, tool, path, output, exitCode, diffs } =
            message
          const call = {
            id,
            title,
            kind,
            status,
            command,
            description: description ?? null,
            tool: tool ?? null,
            path,
            output,
            exitCode,
            diffs,
            truncated: message.truncated,
          }
          const now = runningRef.current ? Date.now() : null
          change(message.subagent, (prev) => upsertToolCall(prev, call, now))
          break
        }
        case "subagent": {
          const { id, parent, title, description, state, stopReason, error, canCancel, task, result } =
            message
          const info: SubagentInfo = { id, parent, title, description, state, stopReason, error, canCancel, task, result }
          const now = runningRef.current ? Date.now() : null
          const added = !knownSubagents.has(info.id)
          knownSubagents.add(info.id)
          const card: ChatEntry = { role: "subagent", id: info.id }
          setSubagents((prev) => {
            const before = prev[info.id]
            const ended = isSubagentActive(info)
              ? null
              : (before?.ended ?? (before?.started != null ? now : null))
            const next = {
              ...prev,
              [info.id]: { ...info, entries: before?.entries ?? [], started: before?.started ?? now, ended },
            }
            // A nested one gets its card in the conversation of the subagent that started it.
            const parent = added && info.parent ? next[info.parent] : undefined
            if (parent) next[parent.id] = { ...parent, entries: [...parent.entries, card] }
            return next
          })
          // One the session's agent started gets its card in the conversation.
          if (added && !info.parent) setEntries((prev) => [...prev, card])
          break
        }
        case "permission_request": {
          const { id, toolCallId, title, kind, command, proposal, options, mcpServer } = message
          const request = { id, toolCallId, title, kind, command, proposal, options, mcpServer }
          change(message.subagent ?? undefined, (prev) => addPermission(prev, request))
          break
        }
        case "turn_start":
          setRunning(true)
          break
        case "permission_answered": {
          const answer = (prev: ChatEntry[]) =>
            setPermissionAnswer(
              prev,
              message.id,
              (request) =>
                message.auto
                  ? AUTO_ANSWER
                  : (request.options.find((o) => o.id === message.optionId)?.name ?? message.optionId)
            )
          setEntries(answer)
          setSubagents((prev) => inSubagents(prev, answer))
          break
        }
        case "permission_closed": {
          const answer = (prev: ChatEntry[]) => setPermissionAnswer(prev, message.id, () => "withdrawn")
          setEntries(answer)
          setSubagents((prev) => inSubagents(prev, answer))
          break
        }
        case "turn_end":
          setRunning(false)
          setStopping(false)
          if (message.stopReason === "cancelled") {
            setEntries((prev) => [...prev, { role: "notice", text: "Stopped." }])
          }
          break
        case "fork_point": {
          // Marks the turn's last entry; the fork button shows below it.
          const { point } = message
          setEntries((prev) => {
            const last = prev.at(-1)
            return last ? [...prev.slice(0, -1), { ...last, forkPoint: point }] : prev
          })
          break
        }
        case "quota":
          setQuota({ connectorId: message.connectorId, pools: message.pools })
          break
        case "settings": {
          // Changed in another window, or the echo of a change here.
          const before = choicesOn()
          applyServerSettings(message.settings)
          if (choicesOn() !== before) post({ type: "set_choices", enabled: choicesOn() })
          break
        }
        case "profiles":
          applyServerProfiles(message)
          break
        case "profile_saved":
          profileChangeAnswered(message.request, message.question ?? null)
          if (message.error) setServerNotice({ id: ++noticeCount, text: message.error })
          break
        case "session_continued":
          setContinuedNote(message.message)
          break
        case "session_blocked":
          setSession(null)
          setBlockedSessionId(current?.sessionId ?? null)
          setBlockedReason(message.message)
          setSavedSettings((prev) => prev ?? undefined)
          setPending(false)
          setOpening(false)
          break
        case "efforts":
          // Asked again the next time: its connector may be allowed by then.
          if (message.error) askedEfforts.current.delete(`${message.connectorId}\n${message.model}`)
          setEfforts((prev) => ({ ...prev, [`${message.connectorId}\n${message.model}`]: message.efforts }))
          break
        case "skills":
          setSkills({ skills: message.skills, error: message.error })
          break
        case "models":
          setModels(message.agents)
          break
        case "remembered":
          setRemembered(message.connectors)
          break
        case "session_settings":
          setSavedSettings(message.settings)
          break
        case "agents":
          setAgentLists(message.agents)
          break
        case "lists_refreshed": {
          const { connectorId, error } = message
          setListRefresh((prev) =>
            error ? { ...prev, [connectorId]: { status: "error", error } } : withoutKey(prev, connectorId)
          )
          break
        }
        case "error": {
          const { connectorId } = message
          const text = message.resetsAt
            ? `${message.message} It resets ${resetText(message.resetsAt)}.`
            : message.message
          if (connectorId) setStartErrors((prev) => ({ ...prev, [connectorId]: text }))
          // An agent that could not start: in an empty conversation its card shows why.
          setEntries((prev) =>
            connectorId && prev.length === 0 ? prev : [...prev, { role: "error", text }]
          )
          setRunning(false)
          setStopping(false)
          setPending(false)
          setOpening(false)
          setSavedSettings(undefined)
          setSwitchingTo(null)
          break
        }
      }
    }
    const onClose = () => {
      if (disposed) return
      // Only the first loss counts: later failed attempts have nothing new to remember.
      if (connected) {
        connected = false
        // Only a session the server has saved (one that got a prompt) can be opened again.
        const stored = saved.some(
          (s) => s.connectorId === current?.connectorId && s.id === current.sessionId
        )
        resume = { session: stored ? current : null, cwd: folder, cutOff: runningRef.current }
      }
      setStatus("offline")
      // The queue is the server's: hello says whether it still has it.
      setQueue((items) => {
        if (items.length) waited = items
        return []
      })
      setRunning(false)
      setStopping(false)
      setPending(false)
      setSwitchingTo(null)
      setOpening(false)
      setSavedSettings(undefined)
      // Answers that will never come.
      setCommit((prev) => (prev.status === "committing" ? { status: "idle", count: prev.count } : prev))
      setStashResult((prev) => (prev.status === "working" ? { status: "idle", count: prev.count } : prev))
      setBranchCreate((prev) => (prev.status === "creating" ? { status: "idle", count: prev.count } : prev))
      setListRefresh({})
      retry = setTimeout(connect, delay)
      delay = Math.min(delay * 2, RETRY_MAX_MS)
    }
    function connect() {
      const url = new URL(wsUrl("/ws"))
      url.searchParams.set("client", pageId())
      socket = new WebSocket(url)
      socketRef.current = socket
      socket.onopen = () => {
        connected = true
        delay = RETRY_MS
        changesRef.current = null
        setStatus("connected")
      }
      socket.onclose = onClose
      socket.onmessage = onMessage
    }
    connect()
    // App settings changed on this page are stored by the server (lib/settings.ts).
    setSettingsSender((settings) => post({ type: "set_settings", settings }))
    setProfilesSender(post)
    return () => {
      disposed = true
      setSettingsSender(null)
      setProfilesSender(null)
      clearTimeout(retry)
      socket.close()
    }
  }, [])

  const connector = connectors.find((c) => c.id === connectorId)

  /** Asks for a model's effort levels (the models of the profiles), once. */
  const requestEfforts = useCallback((connectorId: string, model: string) => {
    const key = `${connectorId}\n${model}`
    if (askedEfforts.current.has(key)) return
    if (post({ type: "get_efforts", connectorId, model })) askedEfforts.current.add(key)
  }, [])

  const setChoices = useCallback((enabled: boolean) => {
    setSetting("interactiveReplies", enabled)
    post({ type: "set_choices", enabled })
  }, [])

  const send = useCallback(
    (
      text: string,
      images: Image[] = [],
      // `choice`: an answer picked in a choices card, `input`: one typed in an input card; both are
      // shown on their card, not as a message.
      { choice = false, input = false }: { choice?: boolean; input?: boolean } = {}
    ) => {
      if (!connector) return false
      setContinuedNote(null)
      const attached = images.length ? { images } : {}
      const sent = input ? INPUT_ANSWER + text : choice ? CHOICE_ANSWER + text : text
      // While a reply runs the server keeps it, and reports it in "queue".
      if (running) return post({ type: "prompt", connectorId: connector.id, text: sent, queued: true, ...attached })
      if (!post({ type: "prompt", connectorId: connector.id, text: sent, ...attached })) return false
      // A request that is no message of the user (a commit message) shows as a one-line note.
      const notice = commitMessageNotice(text)
      setEntries((prev) => [
        ...prev,
        notice
          ? { role: "notice", text: notice }
          : { role: "user", text, ...attached, ...(choice || input ? { choice: true } : {}) },
      ])
      setRunning(true)
      return true
    },
    [connector, running]
  )

  /** Picks a value of one of the session's options; the server answers with "session". */
  // Not "pending": the picker shows the value at once and nothing else locks (the server handles
  // messages in order, so a prompt sent right after uses the new value). Its "session" answer
  // brings the real state, also when the agent refused or one change changed other options.
  const setOption = useCallback((optionId: string, value: string) => {
    if (!post({ type: "set_option", optionId, value })) return
    const withValue = <T extends { options: ConfigOption[] } | null>(prev: T): T =>
      prev && {
        ...prev,
        options: prev.options.map((o) => (o.id === optionId ? { ...o, currentId: value } : o)),
      }
    // While the conversation moves to another connector the pickers show that connector's settings:
    // the change belongs to them, and the server applies it after the switch (messages in order).
    const target = switchingRef.current
    if (target) {
      setSwitchingTo((prev) => prev && { ...prev, settings: withValue(prev.settings) })
      setRemembered((prev) =>
        prev[target.connectorId] ? { ...prev, [target.connectorId]: withValue(prev[target.connectorId]) } : prev
      )
      return
    }
    setSession(withValue)
    const id = connectorIdRef.current
    if (id) setRemembered((prev) => (prev[id] ? { ...prev, [id]: withValue(prev[id]) } : prev))
    setSavedSettings((prev) => (prev ? withValue(prev) : prev))
  }, [])

  /** Stops the running reply (ACP session/cancel); the server answers with turn_end. */
  const stop = useCallback(() => {
    if (post({ type: "cancel" })) setStopping(true)
  }, [])

  const removeQueued = useCallback((id: string) => {
    post({ type: "remove_queued", id })
  }, [])

  /** Stops one subagent; the reply goes on. Its "subagent" update reports the stop. */
  const stopSubagent = useCallback((id: string) => {
    post({ type: "cancel_subagent", id })
  }, [])

  /** Sends the user's choice for a permission request (null = cancel). */
  const answerPermission = useCallback((id: string, optionId: string | null) => {
    if (!post({ type: "permission_response", id, optionId })) return
    const answer = (prev: ChatEntry[]) =>
      setPermissionAnswer(
        prev,
        id,
        (request) => request.options.find((o) => o.id === optionId)?.name ?? "Cancelled"
      )
    setEntries(answer)
    setSubagents((prev) => inSubagents(prev, answer))
  }, [])

  /** Starts a new conversation, with the model of the project's profile; the other option values stay. */
  const newSession = useCallback(() => {
    post({ type: "new_session" })
  }, [])

  /**
   * Moves the conversation to another agent, with one of its models: a new agent session of that
   * connector, the same conversation on screen. "connector_changed" and "session" answer.
   */
  const switchConnector = useCallback(
    (connectorId: string, modelId: string) => {
      if (!post({ type: "switch_connector", connectorId, modelId })) return
      setPending(true)
      // Tango's own record of that connector's settings, with the model picked, shown at once. A
      // connector never used before has none: the pickers keep the old ones until its session is up.
      const stored = remembered[connectorId]
      if (stored) {
        const options = stored.options.map((o) =>
          o.category === "model" && o.choices.some((c) => c.id === modelId) ? { ...o, currentId: modelId } : o
        )
        setSwitchingTo({ connectorId, settings: { ...stored, options } })
      }
    },
    [remembered]
  )

  /** Opens a saved session with its own connector; the server replays its history. */
  const openSession = useCallback((connectorId: string, sessionId: string) => {
    if (connectorId !== connectorIdRef.current) chooseConnector(connectorId)
    post({ type: "open_session", connectorId, sessionId })
  }, [])

  /**
   * Copies the conversation up to a fork point into a new session, which the server then opens
   * (a "conversation" message and its replay follow).
   */
  const fork = useCallback((point: number) => {
    if (post({ type: "fork", point })) setPending(true)
  }, [])

  const renameSession = useCallback((connectorId: string, sessionId: string, title: string) => {
    post({ type: "rename_session", connectorId, sessionId, title })
  }, [])
  const archiveSession = useCallback((connectorId: string, sessionId: string, archived: boolean) => {
    post({ type: "archive_session", connectorId, sessionId, archived })
  }, [])
  const deleteSession = useCallback((connectorId: string, sessionId: string) => {
    post({ type: "delete_session", connectorId, sessionId })
  }, [])
  /** New sessions start in new worktrees, or not; the new session on screen starts again. */
  const setWorktree = useCallback((enabled: boolean) => {
    if (post({ type: "set_worktree", enabled })) setWorktreeMode(enabled)
  }, [])

  /** Asks for the diff of a changed file; the reply arrives as "diff". */
  const requestDiff = useCallback((path: string) => {
    post({ type: "get_diff", path })
  }, [])

  /** History tab: asks for the latest commits, the files of one, or the diff of one of them. */
  const requestLog = useCallback((all: boolean) => post({ type: "get_log", all }), [])
  const requestCommit = useCallback((hash: string) => post({ type: "get_commit", hash }), [])
  const requestCommitDiff = useCallback((hash: string, path: string) => post({ type: "get_commit_diff", hash, path }), [])
  /** A diff tab: the diff of a changed file of that repository (its answer names the repository). */
  const requestWorkingDiff = useCallback((repo: string, path: string) => post({ type: "get_diff", path, repo }), [])

  /** The stash list; the reply arrives as "stashes". */
  const requestStashes = useCallback(() => post({ type: "get_stashes" }), [])

  /** Stashes exactly these changed files; the answer arrives as "stash_result". */
  const stashFiles = useCallback((files: string[], message: string) => {
    if (post({ type: "stash", files, message })) setStashResult((prev) => ({ status: "working", action: "stash", count: prev.count }))
  }, [])

  /** Applies, pops or drops one stash (the hash shows which one the user saw). */
  const stashAction = useCallback((action: "apply" | "pop" | "drop", stash: StashInfo) => {
    if (post({ type: "stash_action", action, index: stash.index, hash: stash.hash })) {
      setStashResult((prev) => ({ status: "working", action, count: prev.count }))
    }
  }, [])

  /** Forgets the last stash answer. */
  const clearStashResult = useCallback(() => {
    setStashResult((prev) => (prev.status === "idle" ? prev : { status: "idle", count: prev.count }))
  }, [])

  /** Throws away the changes of these files; the answer arrives as "discard_result". */
  const discardFiles = useCallback((files: string[]) => {
    if (post({ type: "discard", files })) setDiscard({ status: "working", files })
  }, [])
  const clearDiscard = useCallback(() => setDiscard({ status: "idle" }), [])

  /** Commits exactly these changed files (parts: only some blocks of these). */
  const commitFiles = useCallback((files: string[], message: string, parts: CommitPart[] = []) => {
    if (post({ type: "commit", files, message, ...(parts.length > 0 ? { parts } : {}) })) {
      setCommit((prev) => ({ status: "committing", count: prev.count }))
    }
  }, [])

  /** Forgets the result of the last commit (the user is writing the next one). */
  const clearCommit = useCallback(() => {
    setCommit((prev) => (prev.status === "committing" || prev.status === "idle" ? prev : { status: "idle", count: prev.count }))
  }, [])

  /** Asks the server to look up the changed files again. */
  const refreshChanges = useCallback(() => {
    post({ type: "refresh_changes" })
  }, [])

  /** The branches of one repository of the conversation; they land in repoBranches. */
  const requestBranches = useCallback((repo: string) => {
    post({ type: "get_branches", repo })
  }, [])

  /** Points the Git panel at another repository of the conversation; "changes" and "repos" follow. */
  const selectRepo = useCallback((root: string) => {
    post({ type: "select_repo", root })
  }, [])

  /** The text of a file of the project; it lands in fileContents. */
  const requestFile = useCallback((path: string) => {
    post({ type: "get_file", path })
  }, [])

  /** Replaces the text of a file of the project; the answer lands in fileSaves. `baseMtime` is the one the editor read. */
  const saveFile = useCallback((path: string, text: string, baseMtime: number | null, force = false) => {
    savesSent.current.set(path, text)
    post({ type: "write_file", path, text, baseMtime, force })
  }, [])

  /** A project's new name; "projects" follows. */
  const renameProject = useCallback((id: string, name: string) => {
    post({ type: "rename_project", id, name })
  }, [])
  /** Tango forgets a project and deletes its own folder of it (refused while sessions start in it); "projects" follows. */
  const deleteProject = useCallback((id: string) => {
    post({ type: "delete_project", id })
  }, [])

  /** The files of the session's folders for the search palette; they land in fileList (the old list stays until then). */
  const requestFileList = useCallback(() => {
    post({ type: "list_files" })
  }, [])

  /** Lists a folder of the project (a bookmarked one); it lands in dirListings. */
  const requestDir = useCallback((path: string) => {
    post({ type: "list_dir", path })
  }, [])

  /** Bookmarks a file or folder for the conversation on screen, or removes the bookmark; "bookmarks" follows. */
  const setBookmarked = useCallback((path: string, bookmarked: boolean) => {
    post({ type: bookmarked ? "add_bookmark" : "remove_bookmark", path })
  }, [])

  /** A path the user clicked in a reply, as the agent wrote it: bookmarked, then onPathOpened is told. */
  const openPath = useCallback((path: string) => {
    post({ type: "open_path", path })
  }, [])

  /** The user sees the Bookmarks tab: no bookmark is new any more; "bookmarks" follows. */
  const seenBookmarks = useCallback(() => {
    post({ type: "seen_bookmarks" })
  }, [])

  /** Who is told of each answer to openPath. Returns the way to stop. */
  const onPathOpened = useCallback((handler: (result: PathOpened) => void) => {
    pathOpenedHandler.current = handler
    return () => {
      if (pathOpenedHandler.current === handler) pathOpenedHandler.current = null
    }
  }, [])

  /** Looks for repositories under the folder again; "repos" follows. */
  const refreshRepos = useCallback(() => {
    post({ type: "refresh_repos" })
  }, [])

  const requestProjectFolders = useCallback(() => {
    post({ type: "get_project_folders" })
  }, [])

  /** A skills message; "skills" answers it. */
  const requestSkills = useCallback((request: SkillRequest) => void post(request), [])

  /**
   * Asks an agent for its models and global agent configs (it is started briefly in the home
   * folder); "models", "agents" and "lists_refreshed" follow.
   */

  const refreshLists = useCallback((connectorId: string) => {
    if (post({ type: "refresh_lists", connectorId })) {
      setListRefresh((prev) => ({ ...prev, [connectorId]: { status: "working" } }))
    }
  }, [])

  /** git switch in the working directory; the server answers with "git" (or "error"). */
  const switchBranch = useCallback((branch: string, repo?: string) => {
    post({ type: "switch_branch", branch, repo })
  }, [])

  /** Creates a branch at the current commit and switches to it; the answer arrives as "branch_result". */
  const createBranch = useCallback((name: string, repo?: string) => {
    if (post({ type: "create_branch", name, repo })) setBranchCreate((prev) => ({ status: "creating", count: prev.count }))
  }, [])

  /** Forgets the last branch error (the dialog was closed or edited). */
  const clearBranchCreate = useCallback(() => {
    setBranchCreate((prev) => (prev.status === "idle" ? prev : { status: "idle", count: prev.count }))
  }, [])

  /** Asks the server to switch directory; the reply arrives as a "cwd" (or "error") message. */
  const setCwd = useCallback((path: string) => {
    post({ type: "set_cwd", path })
  }, [])

  /**
   * A new project with a folder of its own; the agent then works in it. From an existing folder:
   * `folder` is linked. Blank: `location`, where its work folder <location>/<name> is made and
   * linked.
   */
  const createProject = useCallback((name: string, link: { folder: string } | { location: string }, profileId?: string) => {
    post({ type: "create_project", name, ...link, profileId, open: true })
  }, [])

  /**
   * A folder the user trusts joins a project, or leaves it; the session on screen in that project
   * starts again with them (server: restartWithFolders).
   */
  const addProjectFolder = useCallback((id: string, path: string) => {
    post({ type: "add_project_folder", id, path })
  }, [])
  const removeProjectFolder = useCallback((id: string, path: string) => {
    post({ type: "remove_project_folder", id, path })
  }, [])

  return {
    status,
    connectors,
    connector,
    selectConnector,
    switchConnector,
    session,
    shownSessionId,
    remembered,
    savedSettings,
    switchingTo,
    pending,
    opening,
    startErrors,
    worktreeMode,
    setWorktree,
    serverNotice,
    setOption,
    answerPermission,
    cwd,
    setCwd,
    projects,
    createProject,
    addProjectFolder,
    removeProjectFolder,
    renameProject,
    deleteProject,
    gitBranch,
    gitBranches,
    gitRemoteBranches,
    switchBranch,
    branchCreate,
    createBranch,
    clearBranchCreate,
    changes,
    changesRepo,
    repos,
    selectedRepo,
    gitOwn,
    repoBranches,
    requestBranches,
    selectRepo,
    refreshRepos,
    projectFolderList,
    requestProjectFolders,
    seenChanges,
    bookmarks,
    setBookmarked,
    fileContents,
    fileSaves,
    requestFile,
    saveFile,
    openPath,
    seenBookmarks,
    onPathOpened,
    dirListings,
    requestDir,
    fileList,
    requestFileList,
    touched,
    diff,
    commit,
    commitFiles,
    discard,
    discardFiles,
    clearDiscard,
    clearCommit,
    requestDiff,
    stashes,
    stashResult,
    requestStashes,
    stashFiles,
    stashAction,
    clearStashResult,
    log,
    commitFilesInfo,
    commitDiff,
    requestLog,
    requestCommit,
    requestCommitDiff,
    fileDiffs,
    requestWorkingDiff,
    refreshChanges,
    models,
    agentLists,
    listRefresh,
    refreshLists,
    skills,
    efforts,
    requestEfforts,
    requestSkills,
    blockedSessionId,
    blockedReason,
    continuedNote,
    conversation,
    changesSeen,
    sessions,
    newSession,
    openSession,
    fork,
    renameSession,
    archiveSession,
    deleteSession,
    entries,
    commands,
    plan,
    usage,
    /** The current agent's plan limits (none if it does not report them). */
    quota: quota && quota.connectorId === connector?.id ? quota.pools : [],
    queue,
    returned,
    removeQueued,
    subagents,
    stopSubagent,
    running,
    stopping,
    stop,
    send,
    /** Choices blocks as buttons, and the instructions for them in every prompt. */
    choices,
    setChoices,
  }
}
