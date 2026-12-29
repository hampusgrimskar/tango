import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react"
import { ArchiveIcon, ArrowDownIcon, GitBranchIcon } from "lucide-react"

import { NewSession } from "@/components/new-session"
import { AppSettings, type SettingsTab } from "@/components/app-settings"
import { SearchPalette } from "@/components/search-palette"
import { ChatEntry, type SubagentLinks } from "@/components/chat-entry"
import { OutlinePanel, PinnedPrompt, useConversationNav } from "@/components/conversation-nav"
import { BranchPicker } from "@/components/branch-picker"
import { ChangesPanel } from "@/components/changes-panel"
import { DiffTab } from "@/components/diff-tab"
import { FileTab } from "@/components/file-tab"
import { FolderContext } from "@/components/image-thumb"
import { BookmarksContext, PathLinkContext } from "@/lib/path-links"
import { AutoApproveContext, NO_RULES } from "@/lib/auto-approve"
import { ProjectBadge } from "@/components/project-badge"
import { BlockedNotice, ContinuedNotice } from "@/components/profile-parts"
import { ProjectPicker } from "@/components/project-picker"
import { ForkButton } from "@/components/fork-button"
import { NotificationPrompt } from "@/components/notification-controls"
import { PlanButton } from "@/components/plan-panel"
import { QuotaStatus, StatusTab } from "@/components/status-bar"
import { TitleBarEnd, TitleBarStart } from "@/components/title-bar"
import { ChatHeader } from "@/components/chat-header"
import { PromptInput } from "@/components/prompt-input"
import { RepoChip } from "@/components/repo-chip"
import { RepoList } from "@/components/repo-list"
import { ProjectPanel } from "@/components/project-panel"
import { BookmarksTab } from "@/components/bookmarks-tab"
import { SidePanel, SideViewButtons, SubagentList, type SideView, type SideViewInfo } from "@/components/side-panel"
import { ResizeHandle, SplitHandle, useStoredSplit } from "@/components/resize-handle"
import { NO_VIEWS, addTerminal, removeTerminal, startTerminals, viewerKey, type DiffSource, type ViewState, type Viewer } from "@/lib/views"
import { ViewerFrameContext, type ViewerFrame } from "@/lib/viewer-frame"
import { blockPicker, emptySelection, signatureOf, type CommitSelection } from "@/lib/commit-selection"
import { SessionSidebar, yourTurn } from "@/components/session-sidebar"
import { SubagentPanel } from "@/components/subagent-panel"
import { ToolGroup } from "@/components/tool-group"
import { terminalPlaces, type TerminalPlace } from "@/lib/terminal-places"
import { TerminalMenu } from "@/components/terminal-menu"
import { TerminalDrawer } from "@/components/terminal-drawer"
import { ThinkingIndicator } from "@/components/thinking-indicator"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import {
  isSubagentActive,
  isWaitingForAnswer,
  subagentWaiting,
  useAgent,
  type ChangedFile,
  type ChatEntry as Entry,
  type CommitPart,
  type SavedSession,
  workingDiffKey,
  commitDiffKey,
} from "@/lib/agent"
import { useAttention, useNotifications, useNotificationSetting } from "@/lib/notifications"
import { commitMessagePrompt, extractCommitMessage } from "@/lib/commit-message"
import { groupToolCalls, type GroupEntry } from "@/lib/tool-groups"
import { profileOf, setAutoApprove, useProfiles } from "@/lib/profiles"
import { useSetting } from "@/lib/settings"
import { useTabFold } from "@/lib/fold-tabs"
import { cn, folderName } from "@/lib/utils"
import { actionForEvent, formatBinding, hasCommandModifier, isEditableTarget, useKeybinds } from "@/lib/keybinds"
import { Toast, type ToastInfo } from "@/components/toast"
import { SubsessionTab } from "@/components/subsession-tab"

/** How far from the end of the conversation (px) the "Go to bottom" button shows. */
const GO_TO_BOTTOM_DISTANCE = 200

/** Where "side by side with the chat" is kept, and the shares of the space of the chat beside the viewer and above the terminals. */
const BESIDE_KEY = "tango.viewerBeside"
const CHAT_SHARE_KEY = "tango.chatShare"
const TERMINAL_SPLIT_KEY = "tango.terminalSplit"
/** The chat and the viewer each keep at least this many px side by side; with less room the viewer covers the chat. */
const MIN_COLUMN = 280

/** Where the side panel's state (open, view) and width are kept for the window. */
const SIDE_PANEL_KEY = "tango.sidePanel"
const SIDE_WIDTH_KEY = "tango.sidePanelWidth"
const SIDE_VIEWS: SideView[] = ["git", "project", "outline", "subagent"]

function readSidePanel(): { open: boolean; view: SideView } {
  try {
    const stored = JSON.parse(localStorage.getItem(SIDE_PANEL_KEY) ?? "null")
    if (stored && typeof stored.open === "boolean" && SIDE_VIEWS.includes(stored.view)) return stored
  } catch {
    // A missing or broken value: the default.
  }
  return { open: false, view: "git" }
}

/** The side panel is 340 px wide at least (room for the view icons beside TitleBarEnd with a profile), and at most 60 % of the window. */
// Windows and Linux draw their window buttons over the panel's top row, beside its view icons.
const MIN_SIDE_WIDTH = window.tangoDesktop && window.tangoDesktop.platform !== "darwin" ? 480 : 340
const clampSideWidth = (width: number) => Math.round(Math.min(Math.max(width, MIN_SIDE_WIDTH), window.innerWidth * 0.6))

/** A conversation renders its last this many items first (see renderFrom in App). */
const TAIL_ITEMS = 40
/** Then the earlier ones, this many at a time, every CHUNK_DELAY_MS. */
const CHUNK_ITEMS = 60
const CHUNK_DELAY_MS = 16



/** A running glide of the conversation to its end (followEnd). */
interface Glide {
  frame: number
  last: number
}

const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)")
/** How fast a glide closes the gap to the end: 63 % of it in this many ms. */
const GLIDE_TIME = 90

/**
 * Moves the conversation to its end. A glide, not the browser's smooth scroll: every frame it
 * moves a share of the way and reads the end again, which a running reply moves and messages
 * change when they get their real height on coming into view (content-visibility). Jumps for a
 * replayed history, a gap taller than the view, or reduced motion. Stops once `following` is
 * false (the user scrolled up).
 */
function followEnd(el: HTMLElement, glide: Glide, instant: boolean, following: () => boolean) {
  const gap = () => el.scrollHeight - el.clientHeight - el.scrollTop
  if (instant || reducedMotion.matches || gap() > el.clientHeight) {
    cancelAnimationFrame(glide.frame)
    glide.frame = 0
    el.scrollTop = el.scrollHeight
    return
  }
  // A glide on its way reads the new end itself.
  if (glide.frame || gap() <= 1) return
  glide.last = performance.now()
  const step = (now: number) => {
    glide.frame = 0
    if (!following()) return
    const left = gap()
    if (left <= 1) {
      el.scrollTop = el.scrollHeight
      return
    }
    const elapsed = Math.min(now - glide.last, 50)
    glide.last = now
    el.scrollTop += Math.max(1, left * (1 - Math.exp(-elapsed / GLIDE_TIME)))
    glide.frame = requestAnimationFrame(step)
  }
  glide.frame = requestAnimationFrame(step)
}

export function App() {
  const agent = useAgent()
  const { status, cwd, setCwd, entries, running, session, pending } = agent
  const connected = status === "connected"
  const notifications = useNotificationSetting()
  useNotifications(agent.sessions, agent.openSession, notifications.enabled)
  useAttention(agent.sessions)
  // The code font size setting (diffs and code blocks) is a CSS variable on the page.
  const codeSize = useSetting("codeSize") ?? 12
  useEffect(() => {
    document.documentElement.style.setProperty("--code-size", `${codeSize}px`)
  }, [codeSize])
  /** The open session, once it is saved (on its first prompt). */
  const openId = session?.sessionId ?? agent.blockedSessionId
  const saved = openId ? agent.sessions.find((s) => s.id === openId) : undefined
  // A message with Undo after archiving.
  const [toast, setToast] = useState<ToastInfo | null>(null)
  const toastCount = useRef(0)
  // An archived session kept its worktrees: why, in place of the archive toast. Its ids are
  // negative, so they never equal an archive toast's.
  const [shownNotice, setShownNotice] = useState(0)
  const notice = agent.serverNotice
  if (notice && notice.id !== shownNotice) {
    setShownNotice(notice.id)
    setToast({ id: -notice.id, text: notice.text, icon: notice.branch ? <GitBranchIcon aria-hidden /> : undefined })
  }
  /** Archives sessions (the user is done with them) or brings them back; archiving can be undone. */
  // The session asked to open, shown in the title and the list at once: the server confirms it only
  // once the agent has loaded it. Dropped once it has.
  const [target, setTarget] = useState<{ connectorId: string; sessionId: string } | null>(null)
  if (target && openId === target.sessionId) setTarget(null)
  const openSession = (connectorId: string, sessionId: string) => {
    setTarget({ connectorId, sessionId })
    agent.openSession(connectorId, sessionId)
  }
  const archiveSessions = (sessions: SavedSession[], archived: boolean) => {
    if (sessions.length === 0) return
    for (const s of sessions) agent.archiveSession(s.connectorId, s.id, archived)
    // The open session was archived: on to the top of Your turn, and a new session when Your turn
    // has no other.
    if (archived && saved && sessions.some((s) => s.id === saved.id)) {
      const gone = new Set(sessions.map((s) => s.id))
      const next = yourTurn(agent.sessions).find((s) => !gone.has(s.id))
      if (next) openSession(next.connectorId, next.id)
      else {
        setTarget(null)
        agent.newSession()
      }
    }
    setToast(
      archived
        ? {
            id: ++toastCount.current,
            text: sessions.length === 1 ? `Archived \u201c${sessions[0].title || "New session"}\u201d` : `Archived ${sessions.length} sessions`,
            icon: <ArchiveIcon aria-hidden />,
            undo: () => {
              for (const s of sessions) agent.archiveSession(s.connectorId, s.id, false)
            },
          }
        : null
    )
  }
  // What the pickers show: the session's settings. While a saved session loads, its own as Tango
  // saved them (none known: none shown); while a new session starts, the agent's last ones.
  const remembered = agent.connector ? agent.remembered[agent.connector.id] : undefined
  const shown =
    agent.switchingTo?.settings ??
    session ??
    (agent.savedSettings === undefined ? remembered : (agent.savedSettings ?? undefined))
  // The connector the pickers belong to: the one the conversation is moving to, while it moves.
  const pickerConnector = agent.switchingTo
    ? (agent.connectors.find((c) => c.id === agent.switchingTo?.connectorId) ?? agent.connector)
    : agent.connector
  const canCompact = agent.commands.some((c) => c.name === "compact") && !running
  const subagentList = Object.values(agent.subagents)
  // A subagent's question holds up the reply too.
  const waitingForAnswer = isWaitingForAnswer(entries) || subagentList.some(subagentWaiting)
  // A new, empty conversation: its agent and folder are chosen in the middle of the page.
  const isNew = connected && entries.length === 0 && !running && !agent.opening
  const headerSession = target ? agent.sessions.find((s) => s.id === target.sessionId) : saved
  const parentSession = headerSession?.parent ? agent.sessions.find((s) => s.id === headerSession.parent) : undefined
  const headerFolder = headerSession?.cwd ?? cwd
  // The profile of the project on screen and what it allows; null: the chosen one is gone, or they cannot be read.
  const projectName = headerFolder && (agent.projects.find((p) => p.root === headerFolder)?.name ?? folderName(headerFolder))
  const profileState = useProfiles()
  const profile = profileOf(profileState, headerFolder ?? "")
  const allowedConnectors = agent.connectors.filter((c) => profile?.connectors.includes(c.id))
  const usedConnector = agent.connectors.find((c) => c.id === (headerSession?.connectorId ?? agent.connector?.id))
  // The server refuses its prompts. A new session gets a connector that is allowed instead.
  const notAllowed = usedConnector !== undefined && !allowedConnectors.includes(usedConnector) && !isNew
  // The server knows more reasons: a folder of the project belongs to another one.
  const blocked = notAllowed || agent.blockedReason !== null
  // A blocked conversation goes on with another agent that the profile allows (not while one starts).
  const canSwitchBlocked = blocked && !isNew && connected && !pending && !running && allowedConnectors.length > 0
  // Forking opens another session: not while this one replies or a session starts.
  const canFork = connected && !running && !pending && !blocked
  /** The search box (Cmd+K: everything, Cmd+P: files only) and the app settings dialog, which the search opens at a tab too. */
  const [searchMode, setSearchMode] = useState<"all" | "files" | null>(null)
  const [appSettingsOpen, setAppSettingsOpen] = useState(false)
  const [appSettingsTab, setAppSettingsTab] = useState<SettingsTab>("general")
  /** The profile the settings pages edit; null: that of the project on screen. */
  const [settingsProfileId, setSettingsProfileId] = useState<string | null>(null)
  /** The prompt bar's settings dialog (Settings2): its button opens it. */
  const [settingsOpen, setSettingsOpen] = useState(false)
  // While an agent starts (pending) the project, the sessions and git stay usable: the server
  // calls the start off when something else is chosen. Only a running reply locks them.
  const projectPicker = () => (
    <ProjectPicker
      cwd={cwd}
      projects={agent.projects}
      disabled={!connected || running}
      onOpen={setCwd}
      onCreate={agent.createProject}
      onAddFolder={agent.addProjectFolder}
      onRemoveFolder={agent.removeProjectFolder}
      onRename={agent.renameProject}
      onDelete={agent.deleteProject}
      sessions={agent.sessions}
    />
  )
  /** The project the sessions list is asked to open (the name in the chat's top row). */
  const [shownProject, setShownProject] = useState<{ folder: string; id: number } | null>(null)
  // Open by default on wide windows only.
  const [sidebarOpen, setSidebarOpen] = useState(() => window.matchMedia("(min-width: 1024px)").matches)
  // What each session shows besides its chat (lib/views.ts), as the user left it: opening a session
  // again brings it back. A conversation without a session yet keys on its number. Terminals belong
  // to their session too; their shells keep running while another session is on screen.
  const [viewsBySession, setViewsBySession] = useState<Record<string, ViewState>>({})
  // By the session's id alone: it stays when the conversation moves to another agent. Known before
  // the agent has loaded the session, so what was open shows at once.
  const sessionKey = agent.shownSessionId ?? `new:${agent.conversation}`
  const keysRef = useRef({ session: sessionKey, conversation: `new:${agent.conversation}` })
  useEffect(() => {
    keysRef.current = { session: sessionKey, conversation: `new:${agent.conversation}` }
  })
  // Stable: memoized callbacks (openSubagent) use it. Changes go to the session on screen; once
  // it has its session, what was kept under the conversation's number is dropped.
  const updateViews = useCallback((change: (views: ViewState) => ViewState) => {
    setViewsBySession((all) => {
      const { session: key, conversation } = keysRef.current
      const next = change(all[key] ?? all[conversation] ?? NO_VIEWS)
      const rest = key === conversation ? all : Object.fromEntries(Object.entries(all).filter(([k]) => k !== conversation))
      return { ...rest, [key]: next }
    })
  }, [])
  const setViewer = useCallback((viewer: Viewer | null) => updateViews((v) => ({ ...v, viewer })), [updateViews])
  const hasRepo = Boolean(agent.changes) || agent.repos.length > 0
  const project = cwd ? agent.projects.find((p) => p.root === cwd) : undefined
  // The newest subagent: the right bar's button opens it.
  const newestSubagent = subagentList.at(-1)
  const hasPrompts = entries.some((entry) => entry.role === "user" && !entry.choice)
  const shownItems = useMemo(() => groupToolCalls(entries), [entries])
  // A long conversation renders from its end: the last TAIL_ITEMS first, then the earlier ones
  // above them, CHUNK_ITEMS at a time, while the view stays where it is (CSS scroll anchoring).
  // `from` is the first item rendered; -1 until the conversation's first items arrived.
  const [windowState, setWindowState] = useState({ conversation: agent.conversation, from: -1 })
  if (windowState.conversation !== agent.conversation) setWindowState({ conversation: agent.conversation, from: -1 })
  const renderFrom = windowState.from === -1 ? Math.max(0, shownItems.length - TAIL_ITEMS) : windowState.from
  // The last entry that is neither a tool call nor a thought: a run of tool calls after it is
  // still going while the reply runs, and folds once the agent writes after it (ToolGroup).
  const lastText = entries.findLastIndex((entry) => entry.role !== "tool" && entry.role !== "thought")
  // The newest entry that waits for the user's answer (an approval): the run before it shows "Waiting for you".
  const pendingFrom = entries.findLastIndex(
    (entry) => (entry.role === "tool" && entry.permission?.answer === null) || (entry.role === "permission" && entry.answer === null)
  )
  // Entries from this index on arrived while the conversation was on screen: they rise and fade in
  // (.chat-enter). A replayed history does not (null while it replays).
  const [live, setLive] = useState({ conversation: agent.conversation, from: agent.opening ? null : 0 })
  if (live.conversation !== agent.conversation || (live.from === null) !== agent.opening) {
    setLive({ conversation: agent.conversation, from: agent.opening ? null : entries.length })
  }
  const changedCount = agent.repos.reduce((sum, repo) => sum + repo.files, 0)
  // What the session on screen shows (a new conversation that just got its session keeps what it had).
  const views = viewsBySession[sessionKey] ?? viewsBySession[`new:${agent.conversation}`] ?? NO_VIEWS
  // A subagent shows once it is known (its session may still be loading).
  const viewer = views.viewer?.kind === "subagent" && !agent.subagents[views.viewer.id] ? null : views.viewer
  // The terminals of all sessions (each id once: a new conversation's may also be stored under its session).
  const allTerminals = [...new Map([...Object.values(viewsBySession), views].flatMap((v) => v.terminals).map((t) => [t.id, t])).values()]
  // The chat and the viewer side by side, if the user wants that and there is room; else the viewer
  // takes the chat's place, and the chat stays mounted underneath (its scroll position and draft kept).
  const [besideWanted, setBesideWanted] = useState(() => localStorage.getItem(BESIDE_KEY) === "true")
  const contentAreaRef = useRef<HTMLDivElement>(null)
  const mainColumnRef = useRef<HTMLDivElement>(null)
  const [roomForBoth, setRoomForBoth] = useState(true)
  useEffect(() => {
    const area = contentAreaRef.current
    if (!area) return
    const observer = new ResizeObserver(() => setRoomForBoth(area.clientWidth >= 2 * MIN_COLUMN))
    observer.observe(area)
    return () => observer.disconnect()
  }, [])
  const beside = viewer !== null && besideWanted && roomForBoth
  const covered = viewer !== null && !beside
  const [chatShare, setChatShare, storeChatShare] = useStoredSplit(CHAT_SHARE_KEY, 0.45, 0.2, 0.8)
  const [terminalSplit, setTerminalSplit, storeTerminalSplit] = useStoredSplit(TERMINAL_SPLIT_KEY, 0.65, 0.2, 0.85)
  /** The chat's share when the line is at `clientX`: both columns keep MIN_COLUMN. */
  const shareAt = (clientX: number) => {
    const box = contentAreaRef.current?.getBoundingClientRect()
    if (!box) return chatShare
    return Math.min(Math.max(clientX - box.left, MIN_COLUMN), box.width - MIN_COLUMN) / box.width
  }
  const chatWidth = beside ? `clamp(${MIN_COLUMN}px, ${chatShare * 100}%, calc(100% - ${MIN_COLUMN}px))` : "100%"
  // Where the open session's terminals can start (lib/terminal-places.ts).
  const sessionFolders = agent.projectFolderList?.folder === cwd ? agent.projectFolderList.entries : null
  // The branch on screen is the session folder's own repository's.
  const ownRoot = project?.own ? project.root : null
  const terminalFolders = useMemo(() => sessionFolders && terminalPlaces(sessionFolders, ownRoot), [sessionFolders, ownRoot])
  // A terminal's shell starts once it has a place, and runs on while it is hidden.
  const terminalCount = useRef(0)
  /** A new terminal, shown; without a place in the project's root (or its first repository). */
  const newTerminal = (place: TerminalPlace | null = terminalFolders?.start ?? null) => {
    const id = `terminal:${++terminalCount.current}`
    updateViews((v) => addTerminal(v, { id, place }))
  }
  // Opened before the server had sent the folders.
  const waitingPlace = views.terminals.some((t) => t.place === null) ? terminalFolders?.start : undefined
  useEffect(() => {
    if (waitingPlace) updateViews((v) => startTerminals(v, waitingPlace))
  }, [waitingPlace, updateViews])
  // Where a new terminal starts is asked for a session's first one and by the "+", if there is a
  // choice (TerminalMenu). "Go to terminal" has the same menu with the open terminals first, to go
  // to one. Asked before the server has sent the folders, it shows once they are
  // there, if the session is still on screen.
  const [terminalMenu, setTerminalMenu] = useState<{ session: string; at: DOMRect | null; for: "first" | "new" | "go"; skip: boolean } | null>(null)
  const askingPlace = terminalMenu?.session === sessionKey
  const askPlace = (at: DOMRect | null, reason: "first" | "new" | "go") => {
    // The button or the shortcut again closes it.
    if (askingPlace) return setTerminalMenu(null)
    // A branch may have changed, or a repository been cloned.
    agent.requestProjectFolders()
    setTerminalMenu({ session: sessionKey, at, for: reason, skip: reason === "first" || (reason === "go" && views.terminals.length === 0) })
  }
  /** Shows a terminal of the session. */
  const showTerminal = (id: string) => {
    updateViews((v) => ({ ...v, terminal: id, drawer: true }))
    // The closing menu gives the focus back to where it was; the terminal gets it after that.
    setTimeout(() => document.querySelector<HTMLElement>("[data-terminals] [data-shown] textarea")?.focus(), 50)
  }
  /** `at`: the button clicked; none for the shortcut. */
  const toggleTerminals = (at: DOMRect | null = null) => {
    if (askingPlace || views.terminals.length === 0) askPlace(at, "first")
    else updateViews((v) => ({ ...v, drawer: !v.drawer }))
  }
  const goToTerminal = () => {
    // Nothing to choose: one terminal, and no folder without one. It shows at once.
    const [only, ...more] = views.terminals
    const free = terminalFolders && [...terminalFolders.places, ...terminalFolders.mains].some((p) => p.path !== only?.place?.path)
    if (!askingPlace && only && more.length === 0 && !free) return showTerminal(only.id)
    askPlace(null, "go")
  }
  const openDiff = (diff: DiffSource) => setViewer({ kind: "diff", diff })
  const openFile = (path: string) => setViewer({ kind: "file", path })
  // The repository of the Git view's changes: a changed file's diff asks for its diff there.
  const changesRoot = agent.changesRepo ?? agent.selectedRepo ?? agent.repos[0]?.root ?? null
  // What the next commit takes. Kept here, so the Git view and a changed file's diff tick the
  // same files and blocks; it starts afresh after each commit or stash, and in another repository.
  const selectionKey = `${agent.changesRepo}-${agent.commit.count}-${agent.stashResult.count}`
  const [selectionState, setSelectionState] = useState<{ key: string; selection: CommitSelection }>(() => ({
    key: selectionKey,
    selection: emptySelection(),
  }))
  if (selectionState.key !== selectionKey) setSelectionState({ key: selectionKey, selection: emptySelection() })
  const commitSelection = selectionState.selection
  const setCommitSelection = (selection: CommitSelection) => setSelectionState({ key: selectionKey, selection })
  // The diff or file on screen: its row in the side panel is marked.
  const shownDiff = viewer?.kind === "diff" ? viewer.diff : null
  const shownWorking = shownDiff?.kind === "working" && shownDiff.repo === changesRoot ? shownDiff.path : null
  const shownCommit = shownDiff?.kind === "commit" ? { hash: shownDiff.hash, path: shownDiff.path } : null
  const shownFile = viewer?.kind === "file" ? viewer.path : null
  // The side panel (components/side-panel.tsx): open or not, the view it shows and its width, kept
  // for the window.
  const [sidePanel, setSidePanel] = useState<{ open: boolean; view: SideView }>(readSidePanel)
  useEffect(() => {
    localStorage.setItem(SIDE_PANEL_KEY, JSON.stringify(sidePanel))
  }, [sidePanel])
  // The Git view's repositories without changes, folded away until asked for.
  const [showUnchangedRepos, setShowUnchangedRepos] = useState(false)
  const [sidePanelWidth, setSidePanelWidth] = useState(() => clampSideWidth(Number(localStorage.getItem(SIDE_WIDTH_KEY)) || 360))
  const [resizingSide, setResizingSide] = useState(false)
  // The views it offers now: Git with a repository, Outline with prompts, Subagents with subagents.
  const subagentsWorking = subagentList.filter(isSubagentActive).length
  const sideViews: SideViewInfo[] = [
    ...(hasRepo
      ? [{ id: "git" as const, hint: changedCount > 0 ? `${changedCount} changed file${changedCount === 1 ? "" : "s"} · history · stash` : "Changes, history and stash" }]
      : []),
    ...(cwd !== null ? [{ id: "project" as const, hint: "The project's folders and repositories" }] : []),
    ...(hasPrompts ? [{ id: "outline" as const, hint: "The prompts of this conversation (Alt+↑ / ↓)" }] : []),
    // Last: it comes and goes, and the icons are aligned left, so the others stay in place.
    ...(subagentList.length > 0
      ? [{ id: "subagent" as const, hint: subagentsWorking > 0 ? `${subagentsWorking} of ${subagentList.length} working` : `${subagentList.length} started by the agent` }]
      : []),
  ]
  // The view chosen, or the first one offered if it is not (no repository any more, say).
  const sideView: SideView = sideViews.some((v) => v.id === sidePanel.view) ? sidePanel.view : (sideViews.find((v) => v.id !== "subagent")?.id ?? sideViews[0]?.id ?? sidePanel.view)
  const sidePanelOpen = sidePanel.open && sideViews.length > 0
  const openSideView = (view: SideView) => {
    if (view === "git") {
      agent.refreshChanges()
      // New clones under the folder show up too.
      agent.refreshRepos()
    }
    setSidePanel({ open: true, view })
  }
  // Its icon, a shortcut or a status item: opens the side panel on that view; pressed again it closes
  // it. The terminal's opens or hides the drawer (its shells keep running).
  const togglePanel = (panel: SideView | "terminal") => {
    if (panel === "terminal") return toggleTerminals()
    if (sidePanelOpen && sideView === panel) return setSidePanel((p) => ({ ...p, open: false }))
    openSideView(panel)
  }
  // A path clicked in a reply or a folder picked in the search: it is a bookmark now. A file opens in
  // the viewer, a folder in the Bookmarks tab's list.
  const [revealedFolder, setRevealedFolder] = useState<{ path: string; n: number } | null>(null)
  const revealCount = useRef(0)
  const forgetRevealed = useCallback(() => setRevealedFolder(null), [])
  useEffect(() =>
    agent.onPathOpened((result) => {
      if (result.error || !result.resolved) {
        setToast({ id: ++toastCount.current, text: result.error ?? `Could not open ${result.path}` })
        return
      }
      if (!result.dir) return openFile(result.resolved)
      // The list is on the prompt box, which a viewer in the chat's place hides.
      if (covered) setViewer(null)
      setRevealedFolder({ path: result.resolved, n: ++revealCount.current })
    })
  )
  // Side by side with the chat, or in its place. Without room for both, side by side makes room:
  // the sessions list closes, and the side panel too if that was not enough (once the list has slid
  // away).
  const roomTimer = useRef(0)
  useEffect(() => () => clearTimeout(roomTimer.current), [])
  const toggleBeside = () => {
    const next = !beside
    localStorage.setItem(BESIDE_KEY, String(next))
    setBesideWanted(next)
    if (!next || roomForBoth) return
    const enough = () => (contentAreaRef.current?.clientWidth ?? 0) >= 2 * MIN_COLUMN
    const closePanel = () => {
      if (!enough()) setSidePanel((p) => ({ ...p, open: false }))
    }
    clearTimeout(roomTimer.current)
    if (sidebarOpen) {
      setSidebarOpen(false)
      roomTimer.current = window.setTimeout(closePanel, reducedMotion.matches ? 0 : 250)
    } else closePanel()
  }
  // The keys of the actions (lib/keybinds.ts, set in the settings) work everywhere, also in the
  // prompt box and the terminal: caught before they reach them. A panel that cannot open now (no
  // repository, no prompts, no subagents) leaves its key alone, as does a plain key (no Ctrl, Alt
  // or Cmd) typed in a field. The theme's key is handled by the theme provider.
  const keybinds = useKeybinds()
  const shortcutRef = useRef<(event: KeyboardEvent) => void>(() => {})
  const onShortcut = (event: KeyboardEvent) => {
    const action = actionForEvent(event, keybinds)
    if (!action || action === "theme") return
    const binding = keybinds[action]
    if (binding && !hasCommandModifier(binding) && isEditableTarget(event.target)) return
    if (action === "search" || action === "searchFiles") {
      event.preventDefault()
      event.stopPropagation()
      // Its own key closes it; the other one switches what it searches.
      const mode = action === "search" ? "all" : "files"
      setSearchMode((open) => (open === mode ? null : mode))
      return
    }
    if (action === "terminalMenu") {
      event.preventDefault()
      event.stopPropagation()
      goToTerminal()
      return
    }
    // In a terminal it closes that one, else the viewer. With nothing to close it does nothing:
    // Cmd+W must not close the window.
    if (action === "closeTab") {
      event.preventDefault()
      event.stopPropagation()
      const inTerminal = event.target instanceof Element && event.target.closest("[data-terminals]") !== null
      if (inTerminal && views.terminal) updateViews((v) => removeTerminal(v, views.terminal!))
      else if (viewer) setViewer(null)
      return
    }
    if (action === "archive") {
      // Not while it works or waits: the reply that ends takes it out of Archived again.
      if (!saved || saved.state === "running" || saved.state === "waiting") return
      event.preventDefault()
      event.stopPropagation()
      archiveSessions([saved], saved.archived !== true)
      return
    }
    const available =
      action === "terminal" ||
      (action === "git" && hasRepo) ||
      (action === "outline" && hasPrompts) ||
      (action === "subagent" && Boolean(newestSubagent))
    if (!available) return
    event.preventDefault()
    event.stopPropagation()
    togglePanel(action)
  }
  // The listener reads the latest state through the ref.
  useEffect(() => {
    shortcutRef.current = onShortcut
  })
  useEffect(() => {
    const listener = (event: KeyboardEvent) => shortcutRef.current(event)
    window.addEventListener("keydown", listener, true)
    return () => window.removeEventListener("keydown", listener, true)
  }, [])
  // Esc closes the viewer, unless something else takes it: a field outside the viewer, a terminal,
  // or an open menu or dialog.
  const viewerRef = useRef<HTMLDivElement>(null)
  const viewerOpen = viewer !== null
  useEffect(() => {
    if (!viewerOpen) return
    const listener = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || !(event.target instanceof Element)) return
      if (event.target.closest("[data-terminals], [role=dialog], [role=menu], [role=listbox]")) return
      if (isEditableTarget(event.target) && !viewerRef.current?.contains(event.target)) return
      setViewer(null)
    }
    window.addEventListener("keydown", listener)
    return () => window.removeEventListener("keydown", listener)
  }, [viewerOpen, setViewer])
  /** Shows a subagent's work in the viewer. */
  const openSubagent = useCallback((id: string) => setViewer({ kind: "subagent", id }), [setViewer])
  // openSubagent is stable, so the (memoized) chat entries skip re-rendering when a panel or the
  // sidebar opens; that matters in long conversations.
  const links: SubagentLinks = {
    subagents: agent.subagents,
    selected: viewer?.kind === "subagent" ? viewer.id : null,
    onOpen: openSubagent,
  }
  // The commit message: the button asks the agent in the chat, and its reply, once it holds a
  // commit block, fills the message field of the Changes panel. `from` is where its entries start.
  const [write, setWrite] = useState<{ conversation: number; from: number } | null>(null)
  const writeFrom = write?.conversation === agent.conversation ? write.from : null
  const writeReplies = writeFrom === null ? [] : entries.slice(writeFrom).filter((e) => e.role === "agent")
  const writtenMessage =
    writeReplies.map((e) => extractCommitMessage(e.text)).findLast((m) => m !== null) ?? null
  const writeState =
    writeFrom === null
      ? "idle"
      : writtenMessage !== null
        ? "done"
        : running
          ? "writing"
          : writeReplies.length > 0
            ? "missing"
            : "idle"
  const writeCommitMessage = (files: ChangedFile[]) => {
    if (agent.send(commitMessagePrompt(files))) {
      setWrite({ conversation: agent.conversation, from: entries.length })
    }
  }
  const commitFiles = (files: string[], message: string, parts: CommitPart[]) => {
    setWrite(null) // the next commit starts with an empty message
    agent.commitFiles(files, message, parts)
  }
  // A running tool shows its own spinner, so no "Thinking…" below it.
  const last = entries.at(-1)
  const toolRunning =
    (last?.role === "tool" && (last.call.status === "pending" || last.call.status === "in_progress")) ||
    // A working subagent's card shows what it does.
    (last?.role === "subagent" && agent.subagents[last.id] && isSubagentActive(agent.subagents[last.id]))
  // No "Thinking…" while the agent waits for an answer, thinks visibly or is already writing.
  const showThinking = running && !waitingForAnswer && !toolRunning && last?.role !== "agent" && last?.role !== "thought"
  const thinkingLabel = agent.stopping ? "Stopping…" : "Thinking…"
  // After a run of tool calls it is the last row of that run's list, not a line of its own.
  const lastItem = shownItems.at(-1)
  const thinkingInGroup =
    showThinking &&
    lastItem?.type === "tools" &&
    last?.role === "tool" &&
    lastItem.indices.at(-1) === entries.length - 1 &&
    lastItem.indices[0] > lastText

  // Follow new messages while the user is at the bottom; leave them alone if they scrolled up.
  const conversationRef = useRef<HTMLElement>(null)
  const atBottomRef = useRef(true)
  // The scroll position at the last scroll event: only a scroll up leaves the end (see onScroll).
  const lastScrollTopRef = useRef(0)
  // Scrolled well away from the end: a "Go to bottom" button shows above the prompt box.
  const [awayFromBottom, setAwayFromBottom] = useState(false)
  // A jump, not a smooth scroll: a running reply moves the end, and messages only get their real
  // height when they come into view (content-visibility), so a smooth scroll stops short. The
  // jump is repeated for a few frames until the end stays put, and new text is followed again.
  const goToBottom = () => {
    const el = conversationRef.current
    if (!el) return
    atBottomRef.current = true
    setAwayFromBottom(false)
    let frames = 0
    const step = () => {
      el.scrollTop = el.scrollHeight
      if (++frames < 10 && el.scrollHeight - el.scrollTop - el.clientHeight > 1) requestAnimationFrame(step)
    }
    step()
  }
  const contentRef = useRef<HTMLDivElement>(null)
  const nav = useConversationNav(conversationRef, contentRef, entries, running)
  // The tabs on the prompt box fold down behind it while the user reads further up.
  const tabFold = useTabFold(conversationRef, contentRef, sessionKey)
  // Following new text glides to the end (followEnd); a replayed history jumps.
  const glideRef = useRef<Glide>({ frame: 0, last: 0 })
  const opening = agent.opening
  // An opened session's history is hidden while it replays and until the view sits at its end
  // (the messages get their real height only when laid out), then shown there at once: no scroll
  // through it from the top.
  const [reveal, setReveal] = useState({ conversation: agent.conversation, shown: !opening })
  if (reveal.conversation !== agent.conversation) setReveal({ conversation: agent.conversation, shown: !opening })
  // Replays again (the agent's history replaces the stored copy): hidden again until settled.
  else if (opening && reveal.shown) setReveal({ ...reveal, shown: false })
  const settling = !reveal.shown
  // The first items are here (not replaying any more): the window's start stays put from now
  // on, so new items append, and the earlier ones fill in above once the view shows.
  if (windowState.from === -1 && shownItems.length > 0 && !opening) {
    setWindowState({ ...windowState, from: Math.max(0, shownItems.length - TAIL_ITEMS) })
  }
  useEffect(() => {
    if (windowState.from <= 0 || settling || opening) return
    const timer = setTimeout(
      () => setWindowState((w) => ({ ...w, from: Math.max(0, w.from - CHUNK_ITEMS) })),
      CHUNK_DELAY_MS
    )
    return () => clearTimeout(timer)
  }, [windowState.from, settling, opening])
  // Earlier items added above: at the end, stay there before the page is drawn (scroll anchoring
  // alone sometimes misses with items whose height is only estimated).
  useLayoutEffect(() => {
    const el = conversationRef.current
    if (el && atBottomRef.current) el.scrollTop = el.scrollHeight
  }, [renderFrom])
  const settlingRef = useRef(settling)
  useEffect(() => {
    settlingRef.current = settling
  })
  useEffect(() => {
    if (!settling || opening) return
    const el = conversationRef.current
    // Jump to the end each frame until its height stays put for 3 frames (at most 30 frames).
    let frames = 0
    let still = 0
    let height = -1
    let frame = 0
    const step = () => {
      if (el) {
        el.scrollTop = el.scrollHeight
        still = el.scrollHeight === height ? still + 1 : 0
        height = el.scrollHeight
      }
      if (!el || still >= 3 || ++frames >= 30) {
        atBottomRef.current = true
        setReveal((r) => ({ ...r, shown: true }))
        return
      }
      frame = requestAnimationFrame(step)
    }
    frame = requestAnimationFrame(step)
    return () => cancelAnimationFrame(frame)
  }, [settling, opening])
  useEffect(() => {
    const el = conversationRef.current
    if (el && atBottomRef.current) followEnd(el, glideRef.current, opening || settling, () => atBottomRef.current)
  }, [entries, agent.subagents, running, opening, settling])
  // Also when the content changes size without new entries (a message laid out when it comes into
  // view, an image or a highlighted code block loading, a tool group opened or folded), or the
  // conversation area itself does (the row above the prompt box appears, the prompt box grows):
  // stay at the end while there. Away from it, a change in size only hides "Go to bottom" (the end
  // came near, e.g. a group below was folded), never shows it: opening a group is not scrolling away.
  useEffect(() => {
    const el = conversationRef.current
    const content = contentRef.current
    if (!el || !content) return
    const observer = new ResizeObserver(() => {
      if (atBottomRef.current) {
        followEnd(el, glideRef.current, settlingRef.current, () => atBottomRef.current)
        return
      }
      const distance = el.scrollHeight - el.scrollTop - el.clientHeight
      if (distance < 40) atBottomRef.current = true
      if (distance <= GO_TO_BOTTOM_DISTANCE) setAwayFromBottom(false)
    })
    observer.observe(content)
    observer.observe(el)
    const glide = glideRef.current
    return () => {
      observer.disconnect()
      cancelAnimationFrame(glide.frame)
      glide.frame = 0
    }
  }, [])
  // The prompt box floats over the end of the conversation, which scrolls on under it: its height
  // (--prompt-h) is the room the conversation keeps free at its end, and lifts "Go to bottom".
  // Set on the element, not as state: it changes as the user types and needs no render.
  // The conversation's scrollbar takes width the prompt box does not have: --scrollbar-w moves
  // the box's right edge in by as much, so both columns line up.
  const promptRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = conversationRef.current
    const prompt = promptRef.current
    if (!el || !prompt) return
    const observer = new ResizeObserver(() => {
      el.style.setProperty("--prompt-h", `${prompt.offsetHeight}px`)
      prompt.style.setProperty("--scrollbar-w", `${el.offsetWidth - el.clientWidth}px`)
    })
    observer.observe(prompt)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  // The reply whose choices (lib/reply-blocks.ts) can still be answered: the latest one, once it is done
  // and nothing was sent after it.
  const lastReply = entries.findLastIndex((entry) => entry.role === "agent")
  const choosable =
    !running && !blocked && lastReply !== -1 && !entries.slice(lastReply + 1).some((entry) => entry.role === "user")
      ? lastReply
      : -1
  const send = agent.send
  const choose = useCallback(
    (text: string, kind: "choice" | "input" = "choice") =>
      void send(text, [], kind === "input" ? { input: true } : { choice: true }),
    [send]
  )
  const quickReply = useCallback((text: string) => void send(text), [send])
  // What a request card needs to approve an MCP server for the agent it asks for.
  const autoApprove = profile?.autoApprove ?? NO_RULES
  const autoApproveProfileId = profile?.id ?? null
  const autoApproveConnectorId = agent.connector?.id ?? null
  const autoApproveContext = useMemo(
    () => ({
      connectorId: autoApproveConnectorId,
      isApproved: (server: string) =>
        autoApproveConnectorId !== null && (autoApprove.mcp[autoApproveConnectorId] ?? []).includes(server),
      approve: (server: string) => {
        if (autoApproveConnectorId === null || autoApproveProfileId === null) return
        const servers = autoApprove.mcp[autoApproveConnectorId] ?? []
        if (servers.includes(server)) return
        void setAutoApprove(autoApproveProfileId, { ...autoApprove, mcp: { ...autoApprove.mcp, [autoApproveConnectorId]: [...servers, server] } })
      },
    }),
    [autoApprove, autoApproveConnectorId, autoApproveProfileId]
  )

  // A new session has no context use to report; an opened one's shows before its messages are drawn.
  const contextUsage = isNew ? null : agent.usage
  // A prompt picked in the Outline brings back the chat it is in, if the viewer covers it.
  const outlineNav = {
    ...nav,
    jumpTo: (index: number) => {
      if (covered) setViewer(null)
      nav.jumpTo(index)
    },
  }
  const diffView = (source: DiffSource) => {
    if (source.kind === "commit") {
      return (
        <DiffTab
          path={source.path}
          where={`Commit ${source.hash.slice(0, 7)}`}
          diff={agent.fileDiffs[commitDiffKey(source.hash, source.path)]}
          version=""
          onRequest={() => agent.requestCommitDiff(source.hash, source.path)}
        />
      )
    }
    // A changed file of the Git view's repository: asked for again when it changes, and its blocks
    // of changes can be ticked for the next commit.
    const changed = source.repo === changesRoot ? agent.changes?.files.find((f) => f.path === source.path) : undefined
    return (
      <DiffTab
        path={source.path}
        where="Changes"
        diff={agent.fileDiffs[workingDiffKey(source.repo, source.path)]}
        version={changed ? signatureOf(changed) : ""}
        onRequest={() => agent.requestWorkingDiff(source.repo, source.path)}
        blocks={
          changed
            ? (total) => blockPicker(commitSelection, setCommitSelection, changed, total, !connected || running || agent.commit.status === "committing")
            : undefined
        }
      />
    )
  }
  const viewerFrame: ViewerFrame = {
    start: !sidebarOpen && !beside,
    end: true,
    beside,
    onBeside: toggleBeside,
    onClose: () => setViewer(null),
    waiting: waitingForAnswer,
  }

  return (
    // Relative image paths in replies are resolved against the conversation's folder.
    <AutoApproveContext value={autoApproveContext}>
      {!sidebarOpen && <Toast toast={toast} onDismiss={() => setToast(null)} />}
    <FolderContext value={cwd}>
    <div className="relative flex h-svh flex-col bg-tg-root text-sm">
    <TitleBarStart sidebarOpen={sidebarOpen} onToggleSidebar={() => setSidebarOpen((open) => !open)} />
    {/* The sessions, the chat with the viewer and the terminals, and the side panel, edge to edge. */}
    <div
      // Read by the top row beside the side panel (HeaderRow in components/title-bar.tsx).
      style={{ "--tg-side-width": sidePanelOpen ? `${sidePanelWidth}px` : "0px" } as CSSProperties}
      className="flex min-h-0 flex-1 islands:gap-1.5 islands:px-1.5 islands:pb-1.5"
    >
      {/* The sessions (their toggle lies over the top, TitleBarStart). Slides in and out: the width (and the gap,
          via the margin) animate to 0 while the list slides left; closed, it is inert. */}
      <div
        inert={!sidebarOpen}
        className={cn(
          "shrink-0 overflow-hidden border-sidebar-border bg-tg-nav transition-[width,opacity] duration-200 ease-out motion-reduce:transition-none",
          sidebarOpen
            ? "w-68 border-r opacity-100 islands:w-64 islands:border-r-0"
            : "w-0 opacity-0 islands:-mr-1.5"
        )}
      >
        <div
          className={cn(
            "flex h-full w-68 flex-col gap-2 pt-11 pb-3 pl-4 islands:w-64 islands:pt-10 islands:pb-2 islands:pl-2 transition-transform duration-200 ease-out motion-reduce:transition-none",
            !sidebarOpen && "-translate-x-full"
          )}
        >
          <div className="min-h-0 flex-1">
            <SessionSidebar
              sessions={agent.sessions}
              projects={agent.projects}
              connectors={agent.connectors}
              current={target ?? session}
              cwd={cwd}
              reveal={shownProject}
              // Also while a reply runs: that session works on in the background.
              disabled={!connected}
              onNew={agent.newSession}
              onOpen={openSession}
              onEditProfiles={(id) => {
                setSettingsProfileId(id)
                setAppSettingsTab("connectors")
                setAppSettingsOpen(true)
              }}
              footer={
                <>
                <AppSettings
                  open={appSettingsOpen}
                  onOpenChange={setAppSettingsOpen}
                  tab={appSettingsTab}
                  projects={agent.projects}
                  profileId={settingsProfileId ?? profile?.id}
                  onProfileChange={setSettingsProfileId}
                  onTabChange={setAppSettingsTab}
                  connectors={agent.connectors}
                  notifications={notifications}
                  choices={agent.choices}
                  onChoicesChange={agent.setChoices}
                  models={agent.models}
                  agents={agent.agentLists}
                  listRefresh={agent.listRefresh}
                  onRefreshLists={agent.refreshLists}
                  skills={agent.skills}
                  efforts={agent.efforts}
                  onRequestEfforts={agent.requestEfforts}
                  onSkillRequest={agent.requestSkills}
                />
                <div className="mr-4 ml-auto flex min-w-0 islands:mr-0">
                  <QuotaStatus pools={agent.quota} connector={agent.connector} />
                </div>
                </>
              }
              notice={sidebarOpen && <Toast inline toast={toast} onDismiss={() => setToast(null)} />}
              searchKey={keybinds.search ? formatBinding(keybinds.search) : null}
              onRename={agent.renameSession}
              onArchive={archiveSessions}
              onDelete={agent.deleteSession}
            />
          </div>
        </div>
      </div>
      {/* The chat and the viewer, with the terminals below. The Rounded themes: a rounded box that starts under the
          top row, which is part of this column. So the box is drawn: its fill behind the content (`before:`), its
          border over it (`after:`), with a 5 px edge in the window's colour that covers the content's square corners. */}
      <div ref={mainColumnRef} className={cn(
          "flex min-w-0 flex-1 flex-col bg-background islands:relative islands:isolate islands:overflow-hidden islands:bg-transparent",
          "islands:before:absolute islands:before:inset-x-0 islands:before:top-10 islands:before:bottom-0 islands:before:rounded-xl islands:before:-z-10 islands:before:bg-background",
          "islands:after:absolute islands:after:inset-x-0 islands:after:top-10 islands:after:bottom-0 islands:after:rounded-xl islands:after:pointer-events-none islands:after:z-30 islands:after:border islands:after:border-border islands:after:shadow-[0_0_0_5px_var(--tg-root)]"
        )}>
        <div ref={contentAreaRef} style={{ flexGrow: views.drawer ? terminalSplit : 1 }} className="relative min-h-0 shrink basis-0">
          {/* The chat: scrolls anywhere in its column, the scrollbar at its edge; its content and
              the prompt stay a centred column. min-w-0: may shrink below its widest line. */}
          <div inert={covered} style={{ width: chatWidth }} className={cn("absolute inset-y-0 left-0 flex flex-col", covered && "opacity-0")}>
          <ChatHeader
            // Another session: a name being typed is not for it.
            key={sessionKey}
            // Where the session works: a session stays in its project.
            project={isNew ? null : projectName}
            badge={
              !isNew && headerFolder && profileState.profiles.length > 1 ? (
                <ProjectBadge
                  folder={headerFolder}
                  label={projectName || headerFolder}
                  sessions={agent.sessions.filter((s) => s.cwd === headerFolder && s.archived !== true)}
                  connectors={agent.connectors}
                  // The header row moves the window in the desktop app.
                  className="no-drag"
                  onEdit={(id) => {
                    setSettingsProfileId(id)
                    setAppSettingsTab("connectors")
                    setAppSettingsOpen(true)
                  }}
                />
              ) : undefined
            }
            onShowProject={() => {
              if (!headerFolder) return
              setSidebarOpen(true)
              setShownProject((last) => ({ folder: headerFolder, id: (last?.id ?? 0) + 1 }))
            }}
            parent={
              parentSession
                ? { title: parentSession.title || "New session", onOpen: () => openSession(parentSession.connectorId, parentSession.id) }
                : null
            }
            // The session being opened at once, else the open one.
            title={headerSession?.title || "New session"}
            onRename={saved ? (title) => agent.renameSession(saved.connectorId, saved.id, title) : undefined}
            start={!sidebarOpen}
            end={!beside}
          />
          <div className={cn("relative flex min-h-0 min-w-0 flex-1 flex-col gap-4 pb-3 pl-6", isNew && "justify-center")}>
            {/* Messages fade out under the top row, which has no line. */}
            {!isNew && <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 z-[5] h-4 bg-linear-to-b from-background to-transparent" />}
            {status === "no token" && (
              <p className={cn("mx-auto w-full max-w-3xl text-muted-foreground", "pr-6")}>
                Open the link with <span className="font-mono">#token=</span> that the server prints
                on startup.
              </p>
            )}

            {status === "offline" && (
              <div role="status" className={cn("pr-6")}>
                <p className="mx-auto flex w-full max-w-3xl items-center gap-2 text-muted-foreground">
                  <Spinner className="size-3.5 motion-reduce:animate-none" aria-hidden />
                  Not connected to the backend. Reconnecting…
                </p>
              </div>
            )}
            {/* While an opened history replays out of sight. */}
            {settling && (
              <div role="status" className="pointer-events-none absolute inset-x-0 top-1/3 flex items-center justify-center gap-2 text-muted-foreground">
                <Spinner className="text-tg-accent motion-reduce:animate-none" aria-hidden />
                <span className="shimmer motion-reduce:shimmer-none">Opening…</span>
              </div>
            )}

            <PathLinkContext value={agent.openPath}>
            <BookmarksContext value={agent.bookmarks}>
            <main
              ref={conversationRef}
              onScroll={(event) => {
                // Our own jumps to the end while an opened history settles.
                if (settlingRef.current) return
                const el = event.currentTarget
                const distance = el.scrollHeight - el.scrollTop - el.clientHeight
                // The event of our own scroll to the end arrives a frame later, when more content
                // (a tool card) may already have arrived below: measured then, it would look like
                // the user left the end, and the new content would stay out of view. So only a
                // scroll up leaves the end; reaching it again picks it back up.
                const scrolledUp = el.scrollTop < lastScrollTopRef.current
                lastScrollTopRef.current = el.scrollTop
                atBottomRef.current = distance < 40 || (atBottomRef.current && !scrolledUp)
                // Shows when the user scrolls up, away from the end; not when the end moved away
                // under them (a tool group opened below) and they scroll on down.
                if (distance <= GO_TO_BOTTOM_DISTANCE) setAwayFromBottom(false)
                else if (scrolledUp && !atBottomRef.current) setAwayFromBottom(true)
              }}
              aria-label="Conversation"
              className={cn(
                "min-h-0 overflow-y-auto transition-[padding] duration-200 motion-reduce:transition-none",
                // A new conversation: the heading and the prompt box sit together in the middle.
                isNew ? "flex-none" : "flex-1",
                "pr-6",
                // Room at the end for the prompt box that floats over it.
                !isNew && "pb-[calc(var(--prompt-h,0px)+0.25rem)]",
                // An opened history replays out of sight; it shows once it sits at its end.
                settling && "invisible"
              )}
            >
              <PinnedPrompt nav={nav} />
              {/* A new, empty conversation: the question and the project; the prompt box sits right below. */}
              {isNew && (
                <div className="mx-auto flex w-full max-w-3xl items-end justify-center">
                  <NewSession
                    connectors={allowedConnectors}
                    selectedId={agent.connector?.id ?? null}
                    startErrors={agent.startErrors}
                    disabled={!connected}
                    onSelect={agent.selectConnector}
                    projectPicker={projectPicker()}
                    worktree={agent.worktreeMode}
                    onWorktree={agent.setWorktree}
                  />
                </div>
              )}
              <div ref={contentRef} className={cn("mx-auto flex w-full min-w-0 max-w-3xl flex-col gap-3", !isNew && "pt-4", "[&>*]:[content-visibility:auto] [&>*]:[contain-intrinsic-size:auto_80px]")}>
                {/* Tool calls in a row show as one collapsed row (lib/tool-groups.ts). */}
                {shownItems.slice(renderFrom).map((item) => {
                  // Keyed by the first entry, the same for a tool call and the group it becomes when
                  // the next call arrives: the row stays mounted and does not fade in again.
                  const first = item.type === "tools" ? item.indices[0] : item.index
                  const enter = live.from !== null && first >= live.from
                  if (item.type === "tools") {
                    const point = entries[item.indices.at(-1)!].forkPoint
                    return (
                      <div key={first} className={cn("flex flex-col gap-3 empty:hidden", enter && "chat-enter")}>
                        <ToolGroup
                          entries={item.indices.map((i) => entries[i] as GroupEntry)}
                          live={running && first > lastText}
                          waiting={running && first > lastText && pendingFrom > (item.indices.at(-1) ?? 0)}
                          idle={thinkingInGroup && item === lastItem ? thinkingLabel : undefined}
                          animate={live.from !== null}
                          onAnswerPermission={agent.answerPermission}
                        />
                        {point !== undefined && <ForkButton point={point} disabled={!canFork} onFork={agent.fork} />}
                      </div>
                    )
                  }
                  const { index } = item
                  const entry = entries[index]
                  return (
                    <div key={first} className={cn("flex flex-col gap-3 empty:hidden", enter && "chat-enter")}>
                      <ChatEntry
                        anchor
                        entry={entry}
                        active={running && index === entries.length - 1}
                        onAnswerPermission={agent.answerPermission}
                        links={links}
                        onChoose={index === choosable ? choose : undefined}
                        onQuickReply={index === choosable ? quickReply : undefined}
                        chosen={entry.role === "agent" ? chosenAfter(entries, index) : undefined}
                      />
                      {/* The end of a turn: the conversation can be forked here. */}
                      {entry.forkPoint !== undefined && (
                        <ForkButton point={entry.forkPoint} disabled={!canFork} onFork={agent.fork} />
                      )}
                    </div>
                  )
                })}
                {/* No "Thinking…" while the agent waits for an answer, thinks visibly or is already writing. */}
                {showThinking && !thinkingInGroup && (
                  <div className="chat-enter">
                    <ThinkingIndicator label={thinkingLabel} />
                  </div>
                )}
              </div>
              {/* Sticks to the bottom of the view, just above the prompt box; takes no space (the
                  button rises out of the 0 px row: items-end). No transform on the button: its
                  pressed style moves it by 1 px and would replace one. */}
              <div className="pointer-events-none sticky bottom-3 z-10 mx-auto flex h-0 w-full max-w-3xl items-end justify-center">
                <Button
                  variant="outline"
                  size="sm"
                  inert={!awayFromBottom}
                  onClick={goToBottom}
                  className={cn(
                    // Hidden it only fades and shrinks: moved down, it would reach past the end of
                    // the conversation and make the scrollable area taller.
                    "pointer-events-auto shrink-0 rounded-full bg-background shadow-sm transition-[opacity,scale] hover:bg-muted dark:bg-background dark:hover:bg-muted duration-150 motion-reduce:transition-none",
                    awayFromBottom ? "opacity-100" : "scale-95 opacity-0"
                  )}
                >
                  <ArrowDownIcon aria-hidden />
                  Go to bottom
                </Button>
              </div>
            </main>
            </BookmarksContext>
            </PathLinkContext>

            <div
              ref={promptRef}
              className={cn(
                "pr-6",
                // Floats over the end of the conversation (the box around both is its containing block);
                // clicks between its parts reach the conversation and its scrollbar.
                !isNew && "pointer-events-none absolute inset-x-0 bottom-3 z-10 pr-[calc(0.75rem+var(--scrollbar-w,0px))] pl-3"
              )}
            >
              {/* Over a conversation the box reaches 0.75rem past the chat column on each side. */}
              <div className={cn("mx-auto w-full", isNew ? "max-w-3xl" : "max-w-[calc(48rem+1.5rem)]")}>
                {notifications.undecided && entries.length > 0 && (
                  <div className="pointer-events-auto">
                    <NotificationPrompt setting={notifications} />
                  </div>
                )}
                {!blocked && agent.continuedNote && (
                  <div className="pointer-events-auto">
                    <ContinuedNotice text={agent.continuedNote} />
                  </div>
                )}
                {blocked && (
                  <div className="pointer-events-auto">
                    <BlockedNotice
                      reason={
                        profile && notAllowed
                          ? `${usedConnector.name} is off in ${profile.name}. Pick another agent below to continue.`
                          : (agent.blockedReason ?? profileState.error ?? "The profile of this project no longer exists")
                      }
                    />
                  </div>
                )}
                {/* What the current reply is doing; the workspace and the limits are in the status tab and the sessions panel. */}
                {agent.plan.length > 0 && (
                  <div className="flex min-w-0 items-center pb-1 *:pointer-events-auto">
                    <PlanButton plan={agent.plan} running={running} />
                  </div>
                )}
                <PromptInput
                  fold={tabFold}
                  commands={agent.commands}
                  usage={contextUsage}
                  quota={agent.quota}
                  settingsOpen={settingsOpen}
                  onSettingsOpenChange={setSettingsOpen}
                  onCompact={canCompact && !blocked ? () => agent.send("/compact") : undefined}
                  queue={agent.queue}
                  onRemoveQueued={agent.removeQueued}
                  returned={agent.returned}
                  cwd={cwd}
                  takesImages={shown?.images ?? false}
                  pickers={{
                    profileId: profile?.id,
                    connectorName: pickerConnector?.name ?? null,
                    connectorId: pickerConnector?.id ?? null,
                    agentOptionId: pickerConnector?.agentOption,
                    options: shown?.options ?? null,
                    onOptionChange: agent.setOption,
                    connectors: allowedConnectors,
                    models: agent.models,
                    onSwitchConnector: agent.switchConnector,
                    // A blocked session can only move to another agent, which the picker offers.
                    locked: !connected || (blocked && !(isNew && profile) && !(canSwitchBlocked)) || running || (pending && !shown),
                    blocked: canSwitchBlocked,
                  }}
                  disabled={!connected || blocked}
                  running={running}
                  stopping={agent.stopping}
                  onStop={agent.stop}
                  onSubmit={agent.send}
                  behind={
                    // Clipped at the prompt box's top edge, where a folding tab goes; open above and beside.
                    <div className="flex items-end gap-2 [clip-path:inset(-100vh_-100vw_0_-100vw)]">
                      <div className="ml-4 flex min-w-0 items-end gap-1">
                        {saved && (
                          <SubsessionTab
                            fold={tabFold}
                            sessions={agent.sessions}
                            openId={saved.id}
                            onOpen={(s) => openSession(s.connectorId, s.id)}
                          />
                        )}
                        <BookmarksTab
                          // Another conversation: its list is rolled down.
                          key={sessionKey}
                          fold={tabFold}
                          bookmarks={agent.bookmarks}
                          listings={agent.dirListings}
                          onList={agent.requestDir}
                          onOpen={openFile}
                          shown={shownFile}
                          onRemove={(path) => agent.setBookmarked(path, false)}
                          onSeen={agent.seenBookmarks}
                          reveal={revealedFolder}
                          onRevealed={forgetRevealed}
                        />
                      </div>
                      <StatusTab fold={tabFold}>
                        {/* The limit is in the sessions panel; while that is closed, here when it is nearly used up. */}
                        {!sidebarOpen && <QuotaStatus pools={agent.quota} connector={agent.connector} onlyWhenClose />}
                        {changedCount > 0 && (
                          <RepoChip repos={agent.repos} open={sidePanelOpen && sideView === "git"} onToggle={() => togglePanel("git")} />
                        )}
                      </StatusTab>
                    </div>
                  }
                />
              </div>
            </div>
          </div>
          </div>
          {/* The viewer: a diff, a file or a subagent, in the chat's place or beside it. */}
          {viewer && (
            <ViewerFrameContext value={viewerFrame}>
              <div
                ref={viewerRef}
                key={viewerKey(viewer)}
                style={{ left: beside ? chatWidth : 0 }}
                className={cn("absolute inset-y-0 right-0", beside && "border-l border-tg-line islands:border-l-0 islands:before:absolute islands:before:top-10 islands:before:bottom-0 islands:before:left-0 islands:before:w-px islands:before:bg-tg-line")}
              >
                {viewer.kind === "subagent" && (
                  <SubagentPanel
                    subagent={agent.subagents[viewer.id]}
                    links={links}
                    onAnswerPermission={agent.answerPermission}
                    onStop={agent.stopSubagent}
                  />
                )}
                {viewer.kind === "file" && (
                  <FileTab
                    path={viewer.path}
                    content={agent.fileContents[viewer.path]}
                    saved={agent.fileSaves[viewer.path]}
                    onRequest={agent.requestFile}
                    onSave={agent.saveFile}
                    bookmarked={agent.bookmarks.some((b) => b.path === viewer.path)}
                    onBookmark={(bookmarked) => agent.setBookmarked(viewer.path, bookmarked)}
                  />
                )}
                {viewer.kind === "diff" && diffView(viewer.diff)}
                {beside && (
                  <ResizeHandle
                    label="Resize the chat and the viewer"
                    value={chatShare * 100}
                    min={20}
                    max={80}
                    onDragStart={() => {}}
                    onDrag={(x) => setChatShare(shareAt(x))}
                    onDragEnd={() => storeChatShare(chatShare)}
                    onStep={(delta) => {
                      const box = contentAreaRef.current?.getBoundingClientRect()
                      if (box) storeChatShare(shareAt(box.left + chatShare * box.width - delta))
                    }}
                  />
                )}
              </div>
            </ViewerFrameContext>
          )}
        </div>
        {views.drawer && (
          <SplitHandle
            label="Resize the terminals"
            fraction={terminalSplit}
            min={0.2}
            max={0.85}
            container={() => mainColumnRef.current}
            onChange={setTerminalSplit}
            onDone={storeTerminalSplit}
          />
        )}
        <div style={{ flexGrow: views.drawer ? 1 - terminalSplit : 0 }} className="min-h-0 shrink basis-0">
          <TerminalDrawer
            open={views.drawer}
            terminals={views.terminals}
            all={allTerminals}
            active={views.terminal}
            onSelect={(id) => updateViews((v) => ({ ...v, terminal: id }))}
            onClose={(id) => updateViews((v) => removeTerminal(v, id))}
            onNew={() => newTerminal()}
            onHide={() => updateViews((v) => ({ ...v, drawer: false }))}
            places={terminalFolders}
            onAsk={(at) => askPlace(at, "new")}
          />
        </div>
      </div>
      {/* The side panel: Git, Project, Outline and Subagents, one at a time. Slides in and out like
          the sessions; its left edge is dragged to resize it. */}
      <div
        inert={!sidePanelOpen}
        style={{ width: sidePanelOpen ? sidePanelWidth : 0 }}
        className={cn(
          "relative shrink-0 overflow-hidden border-sidebar-border transition-[width,opacity] duration-200 ease-out motion-reduce:transition-none",
          sidePanelOpen ? "border-l opacity-100 islands:border-l-0" : "opacity-0 islands:-ml-1.5",
          resizingSide && "transition-none select-none"
        )}
      >
        <div style={{ width: sidePanelWidth }} className="h-full">
          <SidePanel views={<SideViewButtons views={sideViews} open={sidePanelOpen ? sideView : null} onToggle={togglePanel} />}>
            {sideView === "git" &&
              (agent.changes ? (
                      <ChangesPanel
                        // A new form after each commit: its message and ticks are used up.
                        key={`${agent.changesRepo}-${agent.commit.count}-${agent.stashResult.count}`}
                        changes={agent.changes}
                        touched={agent.touched}
                        commit={agent.commit}
                        locked={!connected || running}
                        selection={commitSelection}
                        onSelection={setCommitSelection}
                        onOpenFile={(path) => changesRoot && openDiff({ kind: "working", repo: changesRoot, path })}
                        shown={shownWorking}
                        discard={agent.discard}
                        onDiscard={agent.discardFiles}
                        onDiscardClear={agent.clearDiscard}
                        writtenMessage={writtenMessage}
                        writeState={writeState}
                        onWriteMessage={writeCommitMessage}
                        onCommit={commitFiles}
                        onCommitEdit={agent.clearCommit}
                        stashing={agent.stashResult.status === "working"}
                        onStash={agent.stashFiles}
                        stash={{
                          stashes: agent.stashes,
                          result: agent.stashResult,
                          files: agent.commitFilesInfo,
                          onRequestStashes: agent.requestStashes,
                          onRequestCommit: agent.requestCommit,
                          onOpenFile: (hash, path) => openDiff({ kind: "commit", hash, path }),
                          shown: shownCommit,
                          onAction: agent.stashAction,
                          onClearResult: agent.clearStashResult,
                        }}
                        history={{
                          log: agent.log,
                          files: agent.commitFilesInfo,
                          branch: agent.gitBranch,
                          onRequestLog: agent.requestLog,
                          onRequestCommit: agent.requestCommit,
                          onOpenFile: (hash, path) => openDiff({ kind: "commit", hash, path }),
                          shown: shownCommit,
                        }}
                        branch={agent.gitBranch}
                        repo={
                          agent.repos.length > 0 ? (
                            <RepoList
                              repos={agent.repos}
                              selected={agent.selectedRepo}
                              onSelect={agent.selectRepo}
                              branchOf={(repo) =>
                                repo.branch && (
                                  <BranchPicker
                                    branch={repo.branch}
                                    branches={agent.repoBranches[repo.root]?.branches ?? []}
                                    remoteBranches={agent.repoBranches[repo.root]?.remoteBranches ?? []}
                                    onOpen={() => agent.requestBranches(repo.root)}
                                    disabled={!connected || running}
                                    onSwitch={(branch) => agent.switchBranch(branch, repo.root)}
                                    create={agent.branchCreate}
                                    onCreate={(name) => agent.createBranch(name, repo.root)}
                                    onCreateEdit={agent.clearBranchCreate}
                                    // No chevron: the rows are read as a table (user).
                                    className={cn(
                                      // Its hover stands out from the row's (user): a tint of the text colour, so darker or brighter by theme.
                                      "h-5 [&>svg:last-child]:hidden hover:bg-foreground/10 aria-expanded:bg-foreground/10 dark:hover:bg-foreground/15",
                                      // As bright as the rest of the picked one's row.
                                      repo.root === agent.selectedRepo && "text-foreground"
                                    )}
                                  />
                                )
                              }
                              showUnchanged={showUnchangedRepos}
                              onShowUnchanged={setShowUnchangedRepos}
                            />
                          ) : null
                        }
                      />
              ) : (
                <p className="p-3 text-xs text-muted-foreground">No git repository in this folder.</p>
              ))}
            {sideView === "project" && (
              <ProjectPanel
                project={project}
                entries={sessionFolders}
                onRequest={agent.requestProjectFolders}
                onAdd={agent.addProjectFolder}
                onRemove={agent.removeProjectFolder}
                onTerminal={(entry) => newTerminal(terminalFolders?.places.find((p) => p.path === entry.path))}
              />
            )}
            {sideView === "outline" && <OutlinePanel nav={outlineNav} />}
            {sideView === "subagent" && (
              <SubagentList subagents={subagentList} selected={links.selected} onOpen={openSubagent} />
            )}
          </SidePanel>
        </div>
        {/* Its left edge: dragged, it resizes the panel. */}
        {sidePanelOpen && (
          <div
            role="separator"
            aria-label="Resize the side panel"
            aria-orientation="vertical"
            tabIndex={0}
            onPointerDown={(event) => {
              event.preventDefault()
              event.currentTarget.setPointerCapture(event.pointerId)
              setResizingSide(true)
            }}
            onPointerMove={(event) => {
              if (resizingSide) setSidePanelWidth(clampSideWidth(window.innerWidth - event.clientX))
            }}
            onPointerUp={() => {
              setResizingSide(false)
              localStorage.setItem(SIDE_WIDTH_KEY, String(sidePanelWidth))
            }}
            onKeyDown={(event) => {
              if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return
              event.preventDefault()
              const next = clampSideWidth(sidePanelWidth + (event.key === "ArrowLeft" ? 20 : -20))
              setSidePanelWidth(next)
              localStorage.setItem(SIDE_WIDTH_KEY, String(next))
            }}
            className="absolute inset-y-0 left-0 z-10 w-1.5 cursor-col-resize outline-none focus-visible:bg-tg-text-faint/60"
          />
        )}
      </div>
      <TitleBarEnd
        terminal={{ open: views.drawer, onToggle: toggleTerminals }}
        sidePanel={{ open: sidePanelOpen, available: sideViews.length > 0, onToggle: () => togglePanel(sideView) }}
      />
      {askingPlace && terminalFolders && (
        <TerminalMenu
          at={terminalMenu.at}
          align={terminalMenu.for === "new" ? "start" : "end"}
          skip={terminalMenu.skip}
          terminals={terminalMenu.for === "go" ? views.terminals : null}
          active={views.terminal}
          places={terminalFolders}
          onPick={(place) => {
            setTerminalMenu(null)
            newTerminal(place)
          }}
          onShow={(id) => {
            setTerminalMenu(null)
            showTerminal(id)
          }}
          onClose={() => setTerminalMenu(null)}
        />
      )}
      <SearchPalette
        open={searchMode !== null}
        onOpenChange={(open) => setSearchMode(open ? "all" : null)}
        filesOnly={searchMode === "files"}
        sessions={agent.sessions}
        connected={connected}
        running={running}
        gitBranch={agent.gitBranch}
        gitBranches={agent.gitBranches}
        gitRemoteBranches={agent.gitRemoteBranches}
        onOpenSession={agent.openSession}
        onSwitchBranch={agent.switchBranch}
        onOpenSettings={(tab) => {
          setAppSettingsTab(tab)
          setAppSettingsOpen(true)
        }}
        files={agent.fileList}
        onRequestFiles={agent.requestFileList}
        onOpenFile={openFile}
        onOpenFolder={agent.openPath}
      />
    </div>
    </div>
    </FolderContext>
    </AutoApproveContext>
  )
}

/** The answer picked in a choices card for the reply at `index`: the next message, if it is one. */
function chosenAfter(entries: Entry[], index: number) {
  const next = entries.slice(index + 1).find((entry) => entry.role === "user")
  return next?.role === "user" && next.choice ? next.text : undefined
}


export default App
