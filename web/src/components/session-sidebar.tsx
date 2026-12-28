import { AgentIcon } from "@/components/agent-icon"
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react"
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  ChevronRightIcon,
  EllipsisIcon,
  FolderIcon,
  GitBranchIcon,
  LayersIcon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  SearchIcon,
  SquarePenIcon,
  Trash2Icon,
} from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { ProjectBadge } from "@/components/project-badge"
import { Input } from "@/components/ui/input"
import { ScrollThumb } from "@/components/scroll-thumb"
import { Spinner } from "@/components/ui/spinner"
import { SubsessionSummary } from "@/components/subsession-summary"
import type { ConnectorInfo, Project, SavedSession } from "@/lib/agent"
import { useProfiles } from "@/lib/profiles"
import { subsessionsOf } from "@/lib/subsessions"
import { formatDuration } from "@/lib/tool-groups"
import { useClock } from "@/lib/use-now"
import { cn, shortAge } from "@/lib/utils"

interface SessionSidebarProps {
  sessions: SavedSession[]
  /** For the names of the groups: a session belongs to the project whose root is its folder. */
  projects: Project[]
  /** For the agent's name next to each session. */
  connectors: ConnectorInfo[]
  /** The open session, highlighted. */
  current: { connectorId: string; sessionId: string } | null
  /** The current folder (a project's root); its sessions come first. */
  cwd: string | null
  /** True without a connection to the server. */
  disabled: boolean
  onNew: () => void
  onOpen: (connectorId: string, sessionId: string) => void
  /** "Edit profiles..." in a project's profile menu: opens the settings at that profile. */
  onEditProfiles: (profileId: string) => void
  /** At the bottom left, e.g. the app settings button. */
  footer: ReactNode
  /** Above the footer, e.g. the "Archived · Undo" toast. */
  notice?: ReactNode
  /** The search palette's key as written ("⌘K"), shown in the search field; none without a key. */
  searchKey?: string | null
  onRename: (connectorId: string, sessionId: string, title: string) => void
  /** Archive (true) or bring back (false) these sessions. */
  onArchive: (sessions: SavedSession[], archived: boolean) => void
  onDelete: (connectorId: string, sessionId: string) => void
  /** A project to open in Projects and scroll to; a new `id` for each time it is asked. */
  reveal: { folder: string; id: number } | null
}

/**
 * `text` shortened in the middle so that `fits` accepts it: the first segments and the last one
 * whole (segments end at "." "-" "_" "/"), one "…" between them: "com.ericsson…integrationtest".
 * When even the first and the last segment do not fit, the end of the last one: "…integrationtest".
 */
export function middleTruncate(text: string, fits: (shown: string) => boolean) {
  if (fits(text)) return text
  const parts = text.split(/(?<=[.\-_/])/)
  const last = parts.at(-1) ?? text
  for (let count = parts.length - 2; count >= 1; count--) {
    const head = parts.slice(0, count).join("").replace(/[.\-_/]$/, "")
    const shown = `${head}\u2026${last}`
    if (fits(shown)) return shown
  }
  for (let start = 0; start < last.length; start++) {
    const shown = `\u2026${last.slice(start)}`
    if (fits(shown)) return shown
  }
  return "\u2026"
}

/** One canvas for measuring text, made on first use. */
let measureContext: CanvasRenderingContext2D | null = null

/**
 * A name cut in the middle when it does not fit (middleTruncate): names that share a prefix
 * ("com.ericsson…integrationtest" and "com.ericsson…service") stay apart. It measures its own
 * width, again when that changes.
 */
function MiddleName({ text }: { text: string }) {
  const ref = useRef<HTMLSpanElement>(null)
  const [shown, setShown] = useState(text)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const fit = () => {
      measureContext ??= document.createElement("canvas").getContext("2d")
      if (!measureContext) return
      measureContext.font = getComputedStyle(el).font
      const width = el.clientWidth
      const context = measureContext
      setShown(middleTruncate(text, (t) => context.measureText(t).width <= width))
    }
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(el)
    return () => observer.disconnect()
  }, [text])
  return (
    <span ref={ref} className="min-w-0 flex-1 overflow-hidden whitespace-nowrap">
      {shown}
    </span>
  )
}

/**
 * The sessions listed on their own (not the subsessions), each in the state it has with its
 * subsessions: waiting when one of them waits for the user, else working while one of them works.
 */
function topSessions(sessions: SavedSession[]) {
  const children = subsessionsOf(sessions)
  const nested = new Set([...children.values()].flat().map((s) => s.id))
  return sessions
    .filter((s) => !nested.has(s.id))
    .map((s): SavedSession => {
      const own = children.get(s.id) ?? []
      if (s.state === "waiting" || own.some((c) => c.state === "waiting")) return { ...s, state: "waiting" }
      const working = own.filter((c) => c.state === "running")
      if (s.state === "running" || working.length === 0) return s
      const started = working.flatMap((c) => (c.turnStarted != null ? [c.turnStarted] : []))
      return { ...s, state: "running", turnStarted: started.length ? Math.min(...started) : null }
    })
}

/**
 * The sessions of "Your turn", in its order: every one that is not working and not archived;
 * waiting for an answer first, then failed, then finished and not opened, then the rest, newest
 * first within each.
 */
export function yourTurn(sessions: SavedSession[]) {
  const rank = (s: SavedSession) => (s.state === "waiting" ? 0 : s.state === "error" ? 1 : s.unread === true ? 2 : 3)
  return topSessions(sessions)
    .filter((s) => s.state !== "running" && s.archived !== true)
    .sort((a, b) => rank(a) - rank(b) || b.updatedAt.localeCompare(a.updatedAt))
}

/** A session's state, before its time: working, waiting for the user, failed, finished and not opened. */
function StateMark({ state, finished }: { state: SavedSession["state"]; finished?: boolean }) {
  if (state === "running")
    return <Spinner className="size-3.5 shrink-0 text-tg-accent motion-reduce:animate-none" aria-hidden />
  const color =
    state === "waiting" ? "bg-tg-attention" : state === "error" ? "bg-tg-diff-del" : finished ? "bg-tg-done" : null
  return color && <span aria-hidden className={cn("size-2 shrink-0 rounded-full", color)} />
}

/** The line under a session's row that says how many subsessions it has, and unfolds them. */
function SubsessionLine({
  sessions,
  expanded,
  onToggle,
  time,
  indented,
}: {
  sessions: SavedSession[]
  expanded: boolean
  onToggle: () => void
  /** How long they have worked, when only they do. */
  time: string | null
  /** The session's row is indented (under a project, or in Archived). */
  indented: boolean
}) {
  const working = sessions.some((s) => s.state === "running")
  return (
    <button
      type="button"
      aria-expanded={expanded}
      onClick={onToggle}
      className={cn(
        "flex w-full min-w-0 items-center gap-1.5 py-1.5 pr-4 text-left text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset islands:rounded-md islands:pr-3",
        indented ? "pl-10 islands:pl-9" : "pl-4 islands:pl-3"
      )}
    >
      <SubsessionSummary sessions={sessions} />
      {/* Right of the words: it is a subsession that is waited for. */}
      {!expanded && working && (
        <span className="flex shrink-0 items-center gap-1 tabular-nums">
          <Spinner className="size-3 text-tg-accent motion-reduce:animate-none" aria-hidden />
          {time}
        </span>
      )}
      <span aria-hidden className="flex-1" />
      <ChevronRightIcon className={cn("size-3.5 shrink-0 transition-transform", expanded && "rotate-90")} aria-hidden />
    </button>
  )
}

/** The subsessions of a session, each on a line of its own, inside its card. */
function SubsessionList({
  sessions,
  connectors,
  openId,
  disabled,
  now,
  onOpen,
  onRename,
  onDelete,
  indented,
}: {
  indented: boolean
  sessions: SavedSession[]
  connectors: ConnectorInfo[]
  openId: string | undefined
  disabled: boolean
  now: number
  onOpen: (session: SavedSession) => void
  onRename: (session: SavedSession) => void
  onDelete: (session: SavedSession) => void
}) {
  const [menuFor, setMenuFor] = useState<string | null>(null)
  return (
    <ul className="flex flex-col pb-1">
      {sessions.map((session) => {
        const title = session.title || "New session"
        const agentName = connectors.find((c) => c.id === session.connectorId)?.name ?? session.connectorId
        const isCurrent = session.id === openId
        return (
          <li key={session.id} className="group/sub relative">
            <button
              type="button"
              title={`${title} (${agentName})`}
              aria-current={isCurrent ? "true" : undefined}
              disabled={disabled}
              onClick={() => onOpen(session)}
              className={cn(
                "flex h-7 w-full min-w-0 items-center gap-2 pr-4 text-left text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset disabled:pointer-events-none disabled:opacity-50 islands:rounded-md islands:pr-3",
                indented ? "pl-12 islands:pl-11" : "pl-6 islands:pl-5",
                // A shade darker than the card around it.
                isCurrent ? "bg-foreground/[0.07] font-medium text-tg-text" : "text-tg-text-2 group-hover/sub:bg-foreground/[0.04]"
              )}
            >
              <AgentIcon connectorId={session.connectorId} className="size-3.5 shrink-0" />
              <span className="sr-only">{agentName},</span>
              <span className="min-w-0 flex-1 truncate">{title}</span>
              <span
                className={cn(
                  "flex shrink-0 items-center gap-1.5 font-normal tabular-nums text-muted-foreground group-hover/sub:invisible group-focus-within/sub:invisible",
                  menuFor === session.id && "invisible"
                )}
              >
                <StateMark state={session.state} />
                {session.state === "running" ? (
                  session.turnStarted != null ? formatDuration(now - session.turnStarted) : "…"
                ) : session.state === "waiting" ? (
                  <span className="font-medium text-tg-attention-text">Approve</span>
                ) : session.state === "error" ? (
                  <span className="text-tg-diff-del">Failed</span>
                ) : (
                  shortAge(session.updatedAt, now)
                )}
              </span>
            </button>
            {!disabled && (
              <span
                className={cn(
                  "absolute top-0.5 right-3 hidden group-focus-within/sub:flex group-hover/sub:flex islands:right-1",
                  menuFor === session.id && "flex"
                )}
              >
                <DropdownMenu
                  open={menuFor === session.id}
                  onOpenChange={(open) => setMenuFor(open ? session.id : null)}
                >
                  <DropdownMenuTrigger
                    render={
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label={`Options for ${title}`}
                        title="Options"
                        className="text-muted-foreground hover:bg-sidebar-border/60 hover:text-foreground data-popup-open:bg-sidebar-border/60 data-popup-open:text-foreground"
                      />
                    }
                  >
                    <EllipsisIcon />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-36">
                    <DropdownMenuItem className="cursor-pointer" onClick={() => onRename(session)}>
                      <PencilIcon />
                      Rename
                    </DropdownMenuItem>
                    <DropdownMenuItem variant="destructive" className="cursor-pointer" onClick={() => onDelete(session)}>
                      <Trash2Icon />
                      Delete
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </span>
            )}
          </li>
        )
      })}
    </ul>
  )
}

/** The last part of a path ("/a/b/" → "b"). */
function folderName(path: string) {
  return path.replace(/\/+$/, "").split("/").pop() || path
}

/** Where the folded groups are remembered (only Archived can be folded). */
const FOLDED_KEY = "tango.folded-groups"

// Ids of the fixed groups (no folder path starts with a NUL).
const WORKING_ID = "\u0000working"
const ATTENTION_ID = "\u0000attention"
const OTHER_ID = "\u0000other"
const ARCHIVED_ID = "\u0000archived"
const PROJECTS_ID = "\u0000projects"

/** How many sessions Your turn shows before "Show more". */
const TURN_COUNT = 5
/** How many projects show before the rest go under "Other projects" (pinned ones always show). */
const PROJECT_COUNT = 6

/** Where the pinned projects are remembered (their folders). */
const PINNED_KEY = "tango.pinned-projects"

function loadPinned(): string[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(PINNED_KEY) ?? "[]")
    return Array.isArray(stored) ? stored.filter((f): f is string => typeof f === "string") : []
  } catch {
    return []
  }
}

/** Archived starts folded: it holds what the user is done with. */
function loadFolded(): string[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(FOLDED_KEY) ?? "null")
    return Array.isArray(stored) ? stored.filter((f): f is string => typeof f === "string") : [ARCHIVED_ID]
  } catch {
    return [ARCHIVED_ID]
  }
}

/** A default branch says little in the list: most sessions of a folder are on it. */
const DEFAULT_BRANCHES = new Set(["main", "master"])

/** The context % shows from this much on: a hint that the session will soon need compacting. */
const CONTEXT_SHOWN_FROM = 70

/**
 * The sessions started in Tango, of all agents and projects, in fixed groups: Your turn (every
 * session that is not working and not archived: waiting for an answer first, then failed, then
 * finished and not seen, then the rest, newest first; the first five, then "Show more"); Working
 * (the agent replies); Projects (pinned ones first, then the ones with the newest sessions, the
 * rest under "Other projects"; each folded, one open at a time); and Archived at the bottom (what
 * the user marked as done; folded to start with). A session also shows under its project.
 */
export function SessionSidebar({
  sessions,
  projects,
  connectors,
  current,
  cwd,
  disabled,
  onNew,
  onOpen,
  onEditProfiles,
  footer,
  notice,
  searchKey,
  onRename,
  onArchive,
  onDelete,
  reveal,
}: SessionSidebarProps) {
  const [search, setSearch] = useState("")
  const profileState = useProfiles()
  /** With one profile the projects show no badge. */
  const multi = profileState.profiles.length > 1
  const listRef = useRef<HTMLDivElement>(null)
  const now = useClock(sessions.some((s) => s.state === "running"))
  /** Groups folded; a search shows them all. */
  const [folded, setFolded] = useState<string[]>(loadFolded)
  const toggleFolded = (id: string) => {
    const next = folded.includes(id) ? folded.filter((f) => f !== id) : [...folded, id]
    setFolded(next)
    localStorage.setItem(FOLDED_KEY, JSON.stringify(next))
  }
  /** Your turn shows all its sessions, not only the first TURN_COUNT. */
  const [turnAll, setTurnAll] = useState(false)
  /** Sessions whose subsessions the user showed or hid; else they show when one needs the user or is open. */
  const [toggled, setToggled] = useState<Record<string, boolean>>({})
  /** "Other projects" is open (it starts folded). */
  const [otherOpen, setOtherOpen] = useState(false)
  /** Projects pinned to the top of Projects, by folder. */
  const [pinned, setPinned] = useState<string[]>(loadPinned)
  const togglePin = (folder: string) => {
    const next = pinned.includes(folder) ? pinned.filter((f) => f !== folder) : [...pinned, folder]
    setPinned(next)
    localStorage.setItem(PINNED_KEY, JSON.stringify(next))
  }
  /** The project open in Projects (one at a time); all are folded to start with. */
  const [openProjectId, setOpenProjectId] = useState<string | null>(null)
  const [revealed, setRevealed] = useState(0)
  if (reveal && reveal.id !== revealed) {
    setRevealed(reveal.id)
    setSearch("")
    setFolded(folded.filter((f) => f !== PROJECTS_ID))
    setOpenProjectId(reveal.folder)
  }
  useEffect(() => {
    if (!reveal) return
    // Once the group has unfolded: before that the list may be too short to scroll that far.
    const timer = setTimeout(() => {
      const row = [...(listRef.current?.querySelectorAll<HTMLElement>("[data-project]") ?? [])].find(
        (el) => el.dataset.project === reveal.folder
      )
      const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches
      row?.scrollIntoView({ block: "start", behavior: reduce ? "auto" : "smooth" })
    }, 220)
    return () => clearTimeout(timer)
  }, [reveal])
  /** The session asked to be deleted. */
  const [deleting, setDeleting] = useState<SavedSession | null>(null)
  /** The session being renamed, and the name typed for it. */
  const [renaming, setRenaming] = useState<SavedSession | null>(null)
  const [newName, setNewName] = useState("")
  /** The row (its `key` below) whose ⋯ menu is open: its button stays shown. */
  const [menuFor, setMenuFor] = useState<string | null>(null)
  // The session clicked last, marked as open at once (the server confirms it only once the agent
  // has loaded it; meanwhile the open session is the one from before, then none). Dropped once the
  // server confirms it.
  const [clicked, setClicked] = useState<{ id: string; before: string | undefined } | null>(null)
  if (clicked && current?.sessionId === clicked.id) setClicked(null)
  const openId =
    clicked && (current?.sessionId === clicked.before || !current?.sessionId) ? clicked.id : current?.sessionId
  // Another session opened (e.g. the next one after archiving): its row scrolls into view, the
  // first one not in a folded group. Nothing moves when it is already in view.
  useEffect(() => {
    if (!openId) return
    const frame = requestAnimationFrame(() => {
      const row = [...(listRef.current?.querySelectorAll<HTMLElement>('[aria-current="true"]') ?? [])].find(
        (el) => !el.closest("[inert]")
      )
      const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches
      row?.scrollIntoView({ block: "nearest", behavior: reduce ? "auto" : "smooth" })
    })
    return () => cancelAnimationFrame(frame)
  }, [openId])
  const alsoDeleted = deleting ? (subsessionsOf(sessions).get(deleting.id)?.length ?? 0) : 0
  const saveName = () => {
    const name = newName.trim()
    if (renaming && name && name !== (renaming.title || "New session")) {
      onRename(renaming.connectorId, renaming.id, name)
    }
    setRenaming(null)
  }
  /** The name of the project that starts in `folder`; the folder's name without one. */
  const placeName = (folder: string) => projects.find((p) => p.root === folder)?.name ?? folderName(folder)
  const query = search.trim().toLowerCase()
  const matches = (s: SavedSession) =>
    [s.title ?? "", placeName(s.cwd), connectors.find((c) => c.id === s.connectorId)?.name ?? ""]
      .join(" ")
      .toLowerCase()
      .includes(query)
  // Subsessions are not listed on their own: each is under its parent, wherever that one is.
  const childrenOf = subsessionsOf(sessions)
  const ownState = new Map(sessions.map((s) => [s.id, s.state]))
  const matching = topSessions(sessions).filter((s) => matches(s) || (childrenOf.get(s.id) ?? []).some(matches))
  // Sessions whose turn ended out of sight come first (newest first), then the rest by their last turn.
  const sorted = [...matching].sort(
    (a, b) => Number(b.unread === true) - Number(a.unread === true) || b.updatedAt.localeCompare(a.updatedAt)
  )
  const working = sorted.filter((s) => s.state === "running")
  // Everything that is not working and not archived is the user's turn (yourTurn).
  const needsYou = yourTurn(sorted)
  // What "Archive all" and the hover button can archive: not one that waits for the user.
  const archivable = needsYou.filter((s) => s.state !== "waiting")
  // A search lists every match.
  const turnShown = query || turnAll ? needsYou : needsYou.slice(0, TURN_COUNT)
  const archived = sorted.filter((s) => s.archived === true && s.state !== "running")
  const inProjects = sorted.filter((s) => s.archived !== true)
  const projectGroups = new Map<string, SavedSession[]>()
  // Pinned projects first, then by their newest session (`sorted` is newest first after the unread).
  for (const folder of pinned) if (inProjects.some((s) => s.cwd === folder)) projectGroups.set(folder, [])
  for (const session of [...inProjects].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))) {
    projectGroups.set(session.cwd, [...(projectGroups.get(session.cwd) ?? []), session])
  }
  for (const items of projectGroups.values()) {
    items.sort((a, b) => Number(b.unread === true) - Number(a.unread === true) || b.updatedAt.localeCompare(a.updatedAt))
  }
  const projectList = [...projectGroups]
  const pinnedCount = projectList.filter(([folder]) => pinned.includes(folder)).length
  // A search shows every project; else the pinned ones and the newest, the rest under Other projects.
  const mainCount = query ? projectList.length : Math.max(pinnedCount, PROJECT_COUNT)
  // The current project never hides under Other projects.
  const mainProjects = projectList.filter(([folder], i) => i < mainCount || folder === cwd)
  const otherProjects = projectList.filter(([folder], i) => i >= mainCount && folder !== cwd)
  type Section = {
    id: string
    /** "static": a heading (Your turn, Working, Projects) that folds its rows; "fold": a row that
     * opens and folds its rows; "accordion": one of the projects, open one at a time. */
    mode: "static" | "fold" | "accordion"
    label: string
    hint?: string
    icon?: ReactNode
    items: SavedSession[]
    /** The group mixes projects: each row says which one. */
    showProject: boolean
    /** A project inside "Other projects": its row is indented. */
    indent?: boolean
  }
  const projectsFolded = !query && folded.includes(PROJECTS_ID)
  const projectSection = ([folder, items]: [string, SavedSession[]], indent: boolean) => ({
    id: folder,
    mode: "accordion" as const,
    label: placeName(folder),
    hint: folder,
    icon: multi ? (
      // Room for the profile badge, which is a button beside the row's.
      <span className="size-4 shrink-0" aria-hidden />
    ) : pinned.includes(folder) ? (
      <PinIcon className="size-3.5 shrink-0" aria-hidden />
    ) : (
      <FolderIcon className="size-3.5 shrink-0" aria-hidden />
    ),
    items,
    showProject: false,
    indent,
  })
  const sections: Section[] = [
    ...(needsYou.length > 0 ? [{ id: ATTENTION_ID, mode: "static" as const, label: "Your turn", items: needsYou, showProject: true }] : []),
    ...(working.length > 0 ? [{ id: WORKING_ID, mode: "static" as const, label: "Working", items: working, showProject: true }] : []),
    ...(projectGroups.size > 0 ? [{ id: PROJECTS_ID, mode: "static" as const, label: "Projects", items: inProjects, showProject: false }] : []),
    // Folded, Projects hides its projects (a search shows them).
    ...(projectsFolded ? [] : mainProjects.map((entry) => projectSection(entry, false))),
    ...(otherProjects.length > 0 && !projectsFolded
      ? [
          {
            id: OTHER_ID,
            mode: "accordion" as const,
            label: "Other projects",
            hint: `${otherProjects.length} more projects`,
            icon: <LayersIcon className="size-3.5 shrink-0" aria-hidden />,
            items: otherProjects.flatMap(([, items]) => items),
            showProject: false,
          },
          ...(otherOpen ? otherProjects.map((entry) => projectSection(entry, true)) : []),
        ]
      : []),
    { id: ARCHIVED_ID, mode: "fold" as const, label: "Archived", icon: <ArchiveIcon className="size-3.5 shrink-0" aria-hidden />, items: archived, showProject: true },
  ]

  return (
    <nav
      aria-label="Sessions"
      className="flex h-full w-full shrink-0 flex-col gap-3 islands:pr-2"
    >
      {/* Search on the left, New session as a square-pen icon on the right; without saved
          sessions only the icon shows. It stays put: only the list below scrolls. As far from
          the right edge as the search is from the left one. */}
      <div className="flex shrink-0 items-center gap-1 pb-1 pr-4 islands:pr-0">
        {sessions.length > 0 && (
          <span className="relative min-w-0 flex-1">
            <SearchIcon aria-hidden className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-tg-text-faint" />
            <Input
              type="search"
              aria-label="Search sessions"
              placeholder="Search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              className={cn("h-7 w-full pl-7 text-xs focus-visible:ring-0 md:text-xs plain:border-tg-line plain:bg-tg-field plain:focus-visible:border-tg-focus", searchKey && "pr-11")}
            />
            {searchKey && (
              <kbd
                title="Search everything"
                className="pointer-events-none absolute top-1/2 right-1.5 -translate-y-1/2 rounded border border-sidebar-border px-1 font-sans text-[10px] text-tg-text-faint"
              >
                {searchKey}
              </kbd>
            )}
          </span>
        )}
        <Button
          variant="ghost"
          size="icon-sm"
          className="ml-auto shrink-0 hover:bg-tg-nav-hover plain:text-tg-text-2 plain:hover:bg-tg-row-active plain:hover:text-foreground"
          aria-label="New session"
          title="New session"
          disabled={disabled}
          onClick={onNew}
        >
          <SquarePenIcon />
        </Button>
      </div>
      {/* The list scrolls; the settings below it stay at the bottom. The flat themes: rows across
          the whole panel, square, the text in line with the search. The Rounded themes: rounded
          rows with the same gap on both sides, the scrollbar in the right one. */}
      <div className="group/scroll relative -ml-4 flex min-h-0 flex-1 flex-col islands:-mr-2 islands:ml-0">
      <div
        ref={listRef}
        // The flat themes draw their own scrollbar over the rows (ScrollThumb): a native one
        // takes a strip of its own, and the rows' backgrounds would stop short of the edge.
        className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto [scrollbar-width:none] islands:pr-2 islands:[scrollbar-width:thin]"
      >
        {matching.length === 0 && (
          <p className="px-4 text-xs text-muted-foreground islands:px-2">
            {sessions.length === 0 ? "No saved sessions." : "No session matches."}
          </p>
        )}
        {sections.map(({ id, mode, label, hint, icon, items, showProject, indent }, index) => {
          // A search lists every match.
          const waitingCount = items.filter((s) => s.state === "waiting").length
          const doneCount = items.filter((s) => !s.state && s.unread === true).length
          const workingCount = items.filter((s) => s.state === "running").length
          const isFolded =
            id === OTHER_ID
              ? !otherOpen
              : !query && (mode === "fold" || mode === "static" ? folded.includes(id) : mode === "accordion" && id !== openProjectId)
          // One mark for a folded group: waiting for the user, else finished and not seen, else working.
          const mark =
            waitingCount > 0 ? (
              <span aria-hidden className="size-2 rounded-full bg-tg-attention" />
            ) : doneCount > 0 ? (
              <span aria-hidden className="size-2 rounded-full bg-tg-done" />
            ) : workingCount > 0 ? (
              <Spinner className="size-3 text-tg-accent motion-reduce:animate-none" aria-hidden />
            ) : null
          const statusLabel = [
            label,
            `${items.length} ${items.length === 1 ? "session" : "sessions"}`,
            waitingCount > 0 && `${waitingCount} waiting for you`,
            doneCount > 0 && `${doneCount} finished`,
            workingCount > 0 && `${workingCount} working`,
          ]
            .filter(Boolean)
            .join(", ")
          // Your turn shows its first few rows, then "Show more".
          const rows = id === ATTENTION_ID ? turnShown : items
          return (
            <section
              key={id}
              data-project={mode === "accordion" ? id : undefined}
              className={cn(
                "flex flex-col",
                mode === "accordion" ? "gap-0" : "gap-0.5",
                // The projects' rows follow each other without the space between groups.
                mode === "accordion" && sections[index - 1]?.mode === "accordion" && "-mt-4",
                mode === "accordion" && sections[index - 1]?.id === PROJECTS_ID && "-mt-3.5",
                id === ARCHIVED_ID && "relative -mt-1 pt-1.5 before:absolute before:inset-x-4 before:top-0 before:h-px before:bg-tg-line-subtle islands:before:inset-x-2"
              )}
            >
              <h2 className={cn("text-xs", mode !== "accordion" && "pb-1", mode === "accordion" && "group/project relative", mode === "static" ? "font-medium text-tg-text-faint" : "text-muted-foreground")}>
                {mode === "static" ? (
                  <span className="group/head relative flex h-6 w-full min-w-0 items-center px-4 islands:px-3">
                    <button
                      type="button"
                      aria-expanded={!isFolded}
                      aria-label={statusLabel}
                      onClick={() => toggleFolded(id)}
                      className="flex min-w-0 flex-1 items-center gap-1 rounded text-left outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
                    >
                      <span className="truncate">{label}</span>
                      <ChevronRightIcon
                        aria-hidden
                        className={cn(
                          "size-3 shrink-0 transition-[rotate,opacity] duration-150 motion-reduce:transition-none",
                          !isFolded && "rotate-90 opacity-0 group-hover/head:opacity-100 group-focus-within/head:opacity-100"
                        )}
                      />
                      <span
                        className={cn(
                          "ml-auto flex shrink-0 items-center gap-1.5 tabular-nums",
                          id === ATTENTION_ID && "group-focus-within/head:pr-6 group-hover/head:pr-6 group-has-[[data-popup-open]]/head:pr-6"
                        )}
                      >
                        {isFolded ? mark : id === ATTENTION_ID && waitingCount > 0 && <span aria-hidden className="size-2 rounded-full bg-tg-attention" />}
                        {/* Projects counts its sessions only while folded. */}
                        {(isFolded || id !== PROJECTS_ID) && items.length}
                      </span>
                    </button>
                    <span className="absolute right-3 flex items-center opacity-0 group-focus-within/head:opacity-100 group-hover/head:opacity-100 has-[[data-popup-open]]:opacity-100 islands:right-2">
                      {id === ATTENTION_ID && (
                        <DropdownMenu>
                          <DropdownMenuTrigger
                            render={
                              <Button
                                variant="ghost"
                                size="icon-xs"
                                aria-label="Your turn options"
                                title="Options"
                                className="size-5 text-tg-text-faint hover:bg-sidebar-border/60 hover:text-foreground"
                              />
                            }
                          >
                            <EllipsisIcon />
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end" className="w-44">
                            <DropdownMenuItem
                              className="cursor-pointer"
                              disabled={archivable.length === 0}
                              onClick={() => onArchive(archivable, true)}
                            >
                              <ArchiveIcon />
                              Archive all ({archivable.length})
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      )}
                    </span>
                  </span>
                ) : (
                  <button
                    type="button"
                    title={mode === "accordion" ? `${label}\n${hint}` : hint}
                    aria-expanded={!isFolded}
                    aria-label={statusLabel}
                    onClick={() =>
                      id === OTHER_ID
                        ? setOtherOpen(!otherOpen)
                        : mode === "fold"
                          ? toggleFolded(id)
                          : setOpenProjectId(id === openProjectId ? null : id)
                    }
                    className={cn(
                      "flex h-8 w-full min-w-0 items-center gap-1.5 px-4 text-left outline-none islands:rounded-md islands:px-2 hover:bg-tg-nav-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50",
                      indent && "pl-8 islands:pl-6",
                      id === OTHER_ID && "text-tg-text-faint"
                    )}
                  >
                    <ChevronRightIcon
                      className={cn(
                        "size-3.5 shrink-0 transition-transform duration-150 motion-reduce:transition-none",
                        !isFolded && "rotate-90"
                      )}
                      aria-hidden
                    />
                    {/* A project's icon is covered by the pin button (below) on hover. */}
                    <span className={cn("flex", mode === "accordion" && id !== OTHER_ID && !multi && "group-hover/project:invisible group-has-[[data-pin]:focus-visible]/project:invisible")}>
                      {icon}
                    </span>
                    {mode === "accordion" && id !== OTHER_ID ? <MiddleName text={label} /> : <span className="truncate">{label}</span>}
                    {multi && mode === "accordion" && id !== OTHER_ID ? (
                      <span className="ml-auto flex shrink-0 items-center gap-1 tabular-nums">
                        <span className="flex size-5 items-center justify-center group-hover/project:invisible group-has-[[data-pin]:focus-visible]/project:invisible">
                          {pinned.includes(id) && <PinIcon className="size-3 text-tg-text-faint opacity-60" aria-hidden />}
                        </span>
                        <span className="flex w-5 items-center justify-end gap-1.5">
                          {isFolded && mark}
                          {isFolded && items.length}
                        </span>
                      </span>
                    ) : (
                      isFolded && (
                        <span className="ml-auto flex shrink-0 items-center gap-1.5 tabular-nums">
                          {mark}
                          {items.length}
                        </span>
                      )
                    )}
                  </button>
                )}
                {multi && mode === "accordion" && id !== OTHER_ID && (
                  <ProjectBadge
                    folder={id}
                    label={label}
                    sessions={sessions.filter((x) => x.cwd === id && x.archived !== true)}
                    connectors={connectors}
                    onEdit={onEditProfiles}
                    className={cn("absolute top-1/2 -translate-y-1/2", indent ? "left-[48px] islands:left-[40px]" : "left-[32px] islands:left-[24px]")}
                  />
                )}
                {mode === "accordion" && id !== OTHER_ID && (
                  <button
                    type="button"
                    data-pin
                    aria-label={pinned.includes(id) ? `Unpin ${label}` : `Pin ${label}`}
                    title={pinned.includes(id) ? "Unpin" : "Pin to the top"}
                    onClick={() => togglePin(id)}
                    className={cn(
                      "absolute top-1/2 flex size-5 -translate-y-1/2 items-center justify-center rounded text-muted-foreground opacity-0 outline-none hover:bg-sidebar-border/60 hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring/50 group-hover/project:opacity-100",
                      multi
                        ? "right-[40px] islands:right-[32px]"
                        : indent
                          ? "left-[48px] islands:left-[40px]"
                          : "left-[32px] islands:left-[24px]"
                    )}
                  >
                    {pinned.includes(id) ? <PinOffIcon className="size-3.5" aria-hidden /> : <PinIcon className="size-3.5" aria-hidden />}
                  </button>
                )}
              </h2>
              {/* The rows stay in the page while the group folds: the height animates to 0. */}
              {id !== OTHER_ID && id !== PROJECTS_ID && <div
                inert={isFolded}
                className={cn(
                  "grid transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none",
                  isFolded ? "grid-rows-[0fr] opacity-0" : "grid-rows-[1fr] opacity-100"
                )}
              >
                <div className="min-h-0 overflow-hidden">
                    <ul className="flex flex-col gap-0.5">
                      {rows.map((session) => {
                        const subsessions = childrenOf.get(session.id) ?? []
                        const own = ownState.get(session.id)
                        // Its own reply ended, and only subsessions work: their line has the spinner, not this row.
                        const onSubsessions = session.state === "running" && own !== "running"
                        const elapsed = session.turnStarted != null ? formatDuration(now - session.turnStarted) : "…"
                        const expanded =
                          toggled[session.id] ?? subsessions.some((s) => s.state === "waiting" || s.id === openId)
                        const title = session.title || "New session"
                        const agentName =
                          connectors.find((c) => c.id === session.connectorId)?.name ??
                          session.connectorId
                        // By id alone: the session keeps it when it moves to another agent.
                        const isCurrent = session.id === openId
                        // A session in Working or Requires attention is also under its project: each row has its own menu.
                        const key = `${id}\u0000${session.connectorId}/${session.id}`
                        // The open row is grey, in the flat themes with a teal bar on its left edge; hover
                        // (and an open menu) is grey.
                        // Under a project and in Archived, rows are indented from the group's row.
                        const indented = mode !== "static"
                        const waiting = session.state === "waiting"
                        const finished = !session.state && session.unread === true
                        // An archive button on every row of Your turn, on hover (left of the ⋯ menu).
                        const canArchive = id === ATTENTION_ID
                        const details = [
                          session.state === "waiting" ? (
                            <span key="state" className="min-w-0 truncate font-medium text-tg-attention-text">
                              {own === "waiting" ? "Waiting for approval" : "Approval needed in a subsession"}
                            </span>
                          ) : session.state === "error" ? (
                            <span key="state" title="Its last turn ended with an error" className="shrink-0 text-tg-diff-del">
                              Failed
                            </span>
                          ) : null,
                          // These groups mix projects: say which one.
                          showProject && !waiting ? (
                            <span
                              key="project"
                              title={session.cwd}
                              // Beside a branch, a long name leaves the branch room.
                              className={cn("flex min-w-0 items-center", session.branch && !DEFAULT_BRANCHES.has(session.branch) && "max-w-28")}
                            >
                              <span className="sr-only">project</span>
                              <span className="truncate">{placeName(session.cwd)}</span>
                            </span>
                          ) : null,
                          !waiting && session.branch && !DEFAULT_BRANCHES.has(session.branch) ? (
                            <span key="branch" title={`Branch ${session.branch} at the end of the last turn`} className="flex min-w-0 items-center gap-1">
                              <GitBranchIcon className="size-3 shrink-0" aria-hidden />
                              <span className="sr-only">branch</span>
                              {/* A branch Tango made for a worktree: its id says enough. */}
                              <span className="truncate">{session.branch.replace(/^tango\//, "")}</span>
                            </span>
                          ) : null,
                        ].filter((detail) => detail !== null)
                        return (
                          <li
                            key={key}
                            // One card for the session and its subsessions: grey while one of them is open.
                            className={cn(
                              "relative islands:rounded-md",
                              isCurrent || subsessions.some((s) => s.id === openId)
                                ? "bg-tg-row-selected"
                                : menuFor === key
                                  ? "bg-tg-nav-hover"
                                  : "hover:bg-tg-nav-hover focus-within:bg-tg-nav-hover"
                            )}
                          >
                            {(isCurrent || subsessions.some((s) => s.id === openId)) && (
                              <span aria-hidden className="pointer-events-none absolute inset-y-2 left-0.5 w-[3px] rounded-full bg-tg-accent ambient:inset-y-1.5 ambient:left-0 ambient:rounded-[0_3px_3px_0] islands:hidden" />
                            )}
                          <div className="group relative">
                            <button
                              type="button"
                              title={`${title} (${agentName})`}
                              aria-current={isCurrent ? "true" : undefined}
                              disabled={disabled}
                              onClick={() => {
                                setClicked({ id: session.id, before: current?.sessionId })
                                onOpen(session.connectorId, session.id)
                              }}
                              className={cn(
                                "flex w-full min-w-0 py-1.5 pr-4 text-left outline-none islands:rounded-md islands:pr-3 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset disabled:pointer-events-none disabled:opacity-50",
                                indented ? "pl-10 islands:pl-9" : "pl-4 islands:pl-3"
                              )}
                            >
                              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                                {/* The title, and at its end its state (StateMark) and how long it has
                                    worked, else its last activity; the buttons take that place on hover. */}
                                <span
                                  className={cn(
                                    "flex min-w-0 items-baseline gap-2",
                                    !disabled && (canArchive ? "group-focus-within:pr-12 group-hover:pr-12" : "group-focus-within:pr-6 group-hover:pr-6"),
                                    menuFor === key && (canArchive ? "pr-12" : "pr-6")
                                  )}
                                >
                                  <span
                                    className={cn(
                                      "min-w-0 flex-1 truncate",
                                      // Bold only for what needs you: finished and not opened, or waiting for an answer.
                                      waiting || finished
                                        ? "font-bold text-tg-text"
                                        : isCurrent
                                          ? "font-medium text-tg-text"
                                          : // 500 looks almost bold in Geist on macOS: 450 for the read ones.
                                            "font-[450] text-tg-text-2"
                                    )}
                                  >
                                    {title}
                                  </span>
                                  <span
                                    className={cn(
                                      "flex shrink-0 items-center gap-1.5 self-center text-xs tabular-nums text-muted-foreground",
                                      !disabled && "group-focus-within:hidden group-hover:hidden",
                                      menuFor === key && "hidden"
                                    )}
                                  >
                                    {/* While only subsessions work, their line has the spinner. */}
                                    <StateMark state={onSubsessions ? undefined : session.state} finished={finished} />
                                    {session.state === "running" && !onSubsessions ? (
                                      <>
                                        <span className="sr-only">Working </span>
                                        {elapsed}
                                      </>
                                    ) : (
                                      shortAge(session.updatedAt, now)
                                    )}
                                  </span>
                                </span>
                                <span className="sr-only">
                                  {agentName}
                                  {session.unread && ", done, not opened yet"}
                                </span>
                                {/* What needs saying about its state, then where. The agent is in the tooltip. */}
                                {details.length > 0 && (
                                  <span className="flex h-4 min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                                    {details.map((detail, i) => (
                                      <Fragment key={detail.key}>
                                        {i > 0 && <span aria-hidden>·</span>}
                                        {detail}
                                      </Fragment>
                                    ))}
                                    {session.contextPercent != null &&
                                      session.contextPercent >= CONTEXT_SHOWN_FROM && (
                                      <span
                                        title={`Context window ${Math.round(session.contextPercent)}% full`}
                                        className="ml-auto shrink-0 tabular-nums"
                                      >
                                        {Math.round(session.contextPercent)}%
                                        <span className="sr-only"> of the context window used</span>
                                      </span>
                                    )}
                                  </span>
                                )}
                              </span>
                            </button>
                            {/* At the end of the title line, on hover, when reached with the keyboard
                                or while its menu is open; the title makes room for it then. */}
                            {!disabled && (
                              <span className="absolute top-1 right-3 flex items-center islands:right-1">
                                <span className={cn("hidden items-center group-focus-within:flex group-hover:flex", menuFor === key && "flex")}>
                                {canArchive && (
                                  <Button
                                    variant="ghost"
                                    size="icon-xs"
                                    aria-label={`Archive ${title}`}
                                    title="Archive"
                                    onClick={() => onArchive([session], true)}
                                    className="text-muted-foreground hover:bg-sidebar-border/60 hover:text-foreground"
                                  >
                                    <ArchiveIcon />
                                  </Button>
                                )}
                                <DropdownMenu
                                  open={menuFor === key}
                                  onOpenChange={(open) => setMenuFor(open ? key : null)}
                                >
                                  <DropdownMenuTrigger
                                    render={
                                      <Button
                                        variant="ghost"
                                        size="icon-xs"
                                        aria-label={`Options for ${title}`}
                                        title="Options"
                                        className="text-muted-foreground hover:bg-sidebar-border/60 hover:text-foreground data-popup-open:bg-sidebar-border/60 data-popup-open:text-foreground"
                                      />
                                    }
                                  >
                                    <EllipsisIcon />
                                  </DropdownMenuTrigger>
                                  <DropdownMenuContent align="end" className="w-36">
                                    <DropdownMenuItem
                                      className="cursor-pointer"
                                      onClick={() => {
                                        setRenaming(session)
                                        setNewName(title)
                                      }}
                                    >
                                      <PencilIcon />
                                      Rename
                                    </DropdownMenuItem>
                                    <DropdownMenuItem
                                      className="cursor-pointer"
                                      onClick={() => onArchive([session], session.archived !== true)}
                                    >
                                      {session.archived ? <ArchiveRestoreIcon /> : <ArchiveIcon />}
                                      {session.archived ? "Unarchive" : "Archive"}
                                    </DropdownMenuItem>
                                    <DropdownMenuItem
                                      variant="destructive"
                                      className="cursor-pointer"
                                      onClick={() => setDeleting(session)}
                                    >
                                      <Trash2Icon />
                                      Delete
                                    </DropdownMenuItem>
                                  </DropdownMenuContent>
                                </DropdownMenu>
                                </span>
                              </span>
                            )}
                          </div>
                          {subsessions.length > 0 && (
                            <SubsessionLine
                              sessions={subsessions}
                              expanded={expanded}
                              onToggle={() => setToggled({ ...toggled, [session.id]: !expanded })}
                              time={onSubsessions ? elapsed : null}
                              indented={indented}
                            />
                          )}
                          {subsessions.length > 0 && expanded && (
                            <SubsessionList
                              sessions={subsessions}
                              indented={indented}
                              connectors={connectors}
                              openId={openId}
                              disabled={disabled}
                              now={now}
                              onOpen={(s) => {
                                setClicked({ id: s.id, before: current?.sessionId })
                                onOpen(s.connectorId, s.id)
                              }}
                              onRename={(s) => {
                                setRenaming(s)
                                setNewName(s.title || "New session")
                              }}
                              onDelete={setDeleting}
                            />
                          )}
                          </li>
                        )
                      })}
                    </ul>
                    {id === ATTENTION_ID && !query && needsYou.length > TURN_COUNT && (
                      <button
                        type="button"
                        onClick={() => setTurnAll(!turnAll)}
                        className="w-full px-4 py-1.5 text-left text-xs font-medium text-tg-accent-text outline-none hover:underline plain:text-muted-foreground plain:hover:text-foreground plain:hover:no-underline focus-visible:ring-2 focus-visible:ring-ring/50 islands:rounded-md islands:px-3"
                      >
                        {turnAll ? "Show less" : `Show ${needsYou.length - TURN_COUNT} more`}
                      </button>
                    )}
                </div>
              </div>}
            </section>
          )
        })}
      </div>
      <ScrollThumb target={listRef} className="islands:hidden" />
      </div>
      {notice}
      <div className="flex items-center gap-1">{footer}</div>
      <Dialog open={deleting !== null} onOpenChange={(open) => !open && setDeleting(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete this session?</DialogTitle>
            <DialogDescription>
              “{deleting?.title || "New session"}” is removed from the list and, where the agent
              supports it, from the agent's own history. A reply it is working on is stopped.{" "}
              {alsoDeleted === 1 && "Its subsession is deleted too. "}
              {alsoDeleted > 1 && `Its ${alsoDeleted} subsessions are deleted too. `}
              This cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleting(null)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                if (deleting) onDelete(deleting.connectorId, deleting.id)
                setDeleting(null)
              }}
            >
              Delete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={renaming !== null} onOpenChange={(open) => !open && setRenaming(null)}>
        <DialogContent>
          <form
            className="contents"
            onSubmit={(event) => {
              event.preventDefault()
              saveName()
            }}
          >
            <DialogHeader>
              <DialogTitle>Rename session</DialogTitle>
              <DialogDescription>
                Your name stays: the agent's own titles no longer replace it.
              </DialogDescription>
            </DialogHeader>
            <Input
              autoFocus
              aria-label="Session name"
              value={newName}
              onChange={(event) => setNewName(event.target.value)}
              onFocus={(event) => event.currentTarget.select()}
            />
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setRenaming(null)}>
                Cancel
              </Button>
              <Button type="submit" disabled={!newName.trim()}>
                Rename
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </nav>
  )
}
