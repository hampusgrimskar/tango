import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react"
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
import { Input } from "@/components/ui/input"
import { ScrollThumb } from "@/components/scroll-thumb"
import { Spinner } from "@/components/ui/spinner"
import type { ConnectorInfo, Project, SavedSession } from "@/lib/agent"
import { formatDuration } from "@/lib/tool-groups"
import { cn } from "@/lib/utils"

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
 * The sessions of "Your turn", in its order: every one that is not working and not archived;
 * waiting for an answer first, then failed, then finished and not opened, then the rest, newest
 * first within each.
 */
export function yourTurn(sessions: SavedSession[]) {
  const rank = (s: SavedSession) => (s.state === "waiting" ? 0 : s.state === "error" ? 1 : s.unread === true ? 2 : 3)
  return sessions
    .filter((s) => s.state !== "running" && s.archived !== true)
    .sort((a, b) => rank(a) - rank(b) || b.updatedAt.localeCompare(a.updatedAt))
}

/** The last part of a path ("/a/b/" → "b"). */
function folderName(path: string) {
  return path.replace(/\/+$/, "").split("/").pop() || path
}

/** How long ago `iso` was, short: "now", "5 min ago", "2 h ago", "3 d ago", then the date ("12 Nov"). */
function timeAgo(iso: string, now: number) {
  const minutes = Math.floor((now - Date.parse(iso)) / 60_000)
  if (!(minutes >= 1)) return "now"
  if (minutes < 60) return `${minutes} min ago`
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} h ago`
  if (minutes < 7 * 24 * 60) return `${Math.floor(minutes / (24 * 60))} d ago`
  return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" })
}

/** The current time, again every minute (for "5 min ago"); every second while `fast` (a working session's time). */
function useNow(fast: boolean) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), fast ? 1000 : 60_000)
    return () => clearInterval(timer)
  }, [fast])
  return now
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
  footer,
  notice,
  searchKey,
  onRename,
  onArchive,
  onDelete,
  reveal,
}: SessionSidebarProps) {
  const [search, setSearch] = useState("")
  const listRef = useRef<HTMLDivElement>(null)
  const now = useNow(sessions.some((s) => s.state === "running"))
  /** Groups folded; a search shows them all. */
  const [folded, setFolded] = useState<string[]>(loadFolded)
  const toggleFolded = (id: string) => {
    const next = folded.includes(id) ? folded.filter((f) => f !== id) : [...folded, id]
    setFolded(next)
    localStorage.setItem(FOLDED_KEY, JSON.stringify(next))
  }
  /** Your turn shows all its sessions, not only the first TURN_COUNT. */
  const [turnAll, setTurnAll] = useState(false)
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
  const matching = sessions.filter((s) =>
    [s.title ?? "", placeName(s.cwd), connectors.find((c) => c.id === s.connectorId)?.name ?? ""]
      .join(" ")
      .toLowerCase()
      .includes(query)
  )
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
    icon: pinned.includes(folder) ? (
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
                  <span className="group/head flex h-6 w-full min-w-0 items-center gap-1.5 px-4 islands:px-2">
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
                      <span className="ml-auto flex shrink-0 items-center gap-1.5 tabular-nums">
                        {isFolded ? mark : id === ATTENTION_ID && waitingCount > 0 && <span aria-hidden className="size-2 rounded-full bg-tg-attention" />}
                        {/* Projects counts its sessions only while folded. */}
                        {(isFolded || id !== PROJECTS_ID) && items.length}
                      </span>
                    </button>
                    <span className="flex shrink-0 items-center">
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
                    <span className={cn("flex", mode === "accordion" && id !== OTHER_ID && "group-hover/project:invisible group-has-[[data-pin]:focus-visible]/project:invisible")}>
                      {icon}
                    </span>
                    {mode === "accordion" && id !== OTHER_ID ? <MiddleName text={label} /> : <span className="truncate">{label}</span>}
                    {isFolded && (
                      <span className="ml-auto flex shrink-0 items-center gap-1.5 tabular-nums">
                        {mark}
                        {items.length}
                      </span>
                    )}
                  </button>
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
                      indent ? "left-[48px] islands:left-[40px]" : "left-[32px] islands:left-[24px]"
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
                        const title = session.title || "New session"
                        const agentName =
                          connectors.find((c) => c.id === session.connectorId)?.name ??
                          session.connectorId
                        // By id alone: the session keeps it when it moves to another agent.
                        const isCurrent = session.id === openId
                        // A session in Working or Requires attention is also under its project: each row has its own menu.
                        const key = `${id}\u0000${session.connectorId}/${session.id}`
                        // The open row is grey with a teal bar on its left edge; one waiting for an answer
                        // is faintly amber; hover (and an open menu) is grey.
                        const waiting = session.state === "waiting"
                        const finished = !session.state && session.unread === true
                        // An archive button on every row of Your turn, on hover (left of the ⋯ menu).
                        const canArchive = id === ATTENTION_ID
                        return (
                          <li key={key} className="group relative">
                            {isCurrent && (
                              <span aria-hidden className="pointer-events-none absolute inset-y-2 left-0.5 w-[3px] rounded-full bg-tg-accent ambient:inset-y-1.5 ambient:left-0 ambient:rounded-[0_3px_3px_0]" />
                            )}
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
                                "flex w-full min-w-0 items-start gap-2 px-4 py-1.5 text-left outline-none islands:rounded-md islands:px-2 focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50",
                                isCurrent
                                  ? "bg-tg-row-selected"
                                  : menuFor === key
                                    ? "bg-tg-nav-hover"
                                    : cn(
                                        "group-hover:bg-tg-nav-hover group-focus-within:bg-tg-nav-hover",
                                            )
                              )}
                            >
                              {/* Its state left of the title: the teal spinner while it works, a pulsing
                                  amber dot while it waits for the user, a blue dot when it finished out of
                                  sight, a red dot when it failed; else nothing. The agent's logo is in the
                                  line below. */}
                              <span aria-hidden className="mt-0.5 flex size-4 shrink-0 items-center justify-center">
                                {session.state === "running" ? (
                                  <Spinner className="size-3.5 text-tg-accent motion-reduce:animate-none" aria-hidden />
                                ) : session.state === "waiting" ? (
                                  <span className="size-2 rounded-full bg-tg-attention" />
                                ) : session.state === "error" ? (
                                  <span className="size-2 rounded-full bg-tg-diff-del" />
                                ) : finished ? (
                                  <span className="size-2 rounded-full bg-tg-done" />
                                ) : null}
                              </span>
                              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                                <span
                                  className={cn(
                                    "truncate",
                                    // Bold only for what needs you: finished and not opened, or waiting for an answer.
                                    waiting || finished
                                      ? "font-bold text-tg-text"
                                      : isCurrent
                                        ? "font-medium text-tg-text"
                                        : // 500 looks almost bold in Geist on macOS: 450 for the read ones.
                                          "font-[450] text-tg-text-2",
                                    !disabled && (canArchive ? "group-focus-within:pr-12 group-hover:pr-12" : "group-focus-within:pr-6 group-hover:pr-6"),
                                    menuFor === key && (canArchive ? "pr-12" : "pr-6")
                                  )}
                                >
                                  {title}
                                </span>
                                {/* What it is doing now, else its last activity; then where. The agent is in
                                    the tooltip (its logo is by the open session's model picker). Each state has its own words besides the mark
                                    left of the title; a working one has the line in accent
                                    text, waiting a hand and amber words. */}
                                <span
                                  className={cn(
                                    "flex h-4 min-w-0 items-center gap-1.5 text-xs text-muted-foreground",
                                    // A working one: the line in the accent text.
                                    session.state === "running" && "text-tg-accent-text plain:text-tg-text-2"
                                  )}
                                >
                                  <span className="sr-only">{agentName},</span>
                                  {session.state === "running" ? (
                                    <span className="shrink-0 tabular-nums">
                                      Working{session.turnStarted != null ? ` · ${formatDuration(now - session.turnStarted)}` : "…"}
                                    </span>
                                  ) : session.state === "waiting" ? (
                                    <span className="shrink-0 font-medium text-tg-attention-text">Waiting for approval</span>
                                  ) : session.state === "error" ? (
                                    <span title="Its last turn ended with an error" className="shrink-0">
                                      Failed · {timeAgo(session.updatedAt, now)}
                                    </span>
                                  ) : session.unread ? (
                                    <span
                                      title="Its turn ended while you were in another session"
                                      className="shrink-0"
                                    >
                                      <span className="font-medium text-tg-done-text">Done</span> · {timeAgo(session.updatedAt, now)}
                                      <span className="sr-only">, not opened yet</span>
                                    </span>
                                  ) : (
                                    <span className="shrink-0">{timeAgo(session.updatedAt, now)}</span>
                                  )}
                                  {/* These groups mix projects: say which one. */}
                                  {showProject && !waiting && (
                                    <span
                                      title={session.cwd}
                                      className="flex min-w-0 max-w-28 items-center gap-1"
                                    >
                                      <span aria-hidden>·</span>
                                      <span className="sr-only">project</span>
                                      <span className="truncate">{placeName(session.cwd)}</span>
                                    </span>
                                  )}
                                  {!waiting && session.branch && !DEFAULT_BRANCHES.has(session.branch) && (
                                    <span
                                      title={`Branch ${session.branch} at the end of the last turn`}
                                      className="flex min-w-0 items-center gap-0.5"
                                    >
                                      <span aria-hidden>·</span>
                                      <GitBranchIcon className="ml-1 size-3 shrink-0" aria-hidden />
                                      <span className="sr-only">branch</span>
                                      <span className="truncate font-mono">{session.branch}</span>
                                    </span>
                                  )}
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
                          </li>
                        )
                      })}
                    </ul>
                    {id === ATTENTION_ID && !query && needsYou.length > TURN_COUNT && (
                      <button
                        type="button"
                        onClick={() => setTurnAll(!turnAll)}
                        className="w-full px-4 py-1.5 pl-10 text-left text-xs font-medium text-tg-accent-text outline-none hover:underline plain:text-muted-foreground plain:hover:text-foreground plain:hover:no-underline focus-visible:ring-2 focus-visible:ring-ring/50 islands:rounded-md islands:pl-8"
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
              supports it, from the agent's own history. A reply it is working on is stopped. This
              cannot be undone.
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
