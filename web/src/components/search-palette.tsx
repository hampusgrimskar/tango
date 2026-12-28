import { useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import {
  FileIcon,
  FolderIcon,
  GitBranchIcon,
  MonitorIcon,
  MoonIcon,
  SearchIcon,
  SettingsIcon,
  SunIcon,
} from "lucide-react"

import { AgentIcon } from "@/components/agent-icon"
import { SETTINGS_TABS, type SettingsTab } from "@/components/app-settings"
import { useTheme } from "@/components/theme-provider"
import { EXTRA_THEMES } from "@/lib/themes"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import type { ProjectFileList, SavedSession } from "@/lib/agent"
import { apiFetch } from "@/lib/api"
import { searchFiles, type FileHit } from "@/lib/file-search"
import { formatBinding, useKeybinds } from "@/lib/keybinds"
import { cn } from "@/lib/utils"

/** A session that has the text in one of its messages (server/src/search.ts). */
interface ContentHit {
  connectorId: string
  sessionId: string
  role: "user" | "agent"
  snippet: string
  matches: number
}

/** Shortest text the server searches the messages for. */
const MIN_CONTENT_QUERY = 2
/** How long typing must pause before the messages are searched. */
const CONTENT_DELAY = 250
/** Without a text: how many recent sessions are listed. */
const RECENT_SESSIONS = 6
/** Most results per group while typing (messages: all the server returns). */
const GROUP_LIMIT = 8
/** Most files listed when only files are searched (Cmd+P). */
const FILES_ONLY_LIMIT = 50

interface Item {
  id: string
  group: string
  icon: ReactNode
  title: string
  /** Found by these too. */
  words?: string
  /** A second line, e.g. the folder or a snippet of the message. */
  detail?: string
  /** The text of `detail` to mark. */
  mark?: string
  /** Shown at the right end. */
  hint?: string
  run: () => void
}

export interface SearchPaletteProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Files only (Cmd+P), else everything (Cmd+K). */
  filesOnly?: boolean
  sessions: SavedSession[]
  /** The backend is connected: sessions can be opened, folders and branches changed. */
  connected: boolean
  /** A reply is running: the folder and the branch cannot change now. */
  running: boolean
  gitBranch: string | null
  gitBranches: string[]
  gitRemoteBranches: string[]
  onOpenSession: (connectorId: string, sessionId: string) => void
  onSwitchBranch: (branch: string) => void
  onOpenSettings: (tab: SettingsTab) => void
  /** The files of the session's folders; null until the server sent them. */
  files: ProjectFileList | null
  /** Asks the server for `files` (each time the palette opens). */
  onRequestFiles: () => void
  /** Opens a file in the viewer. */
  onOpenFile: (path: string) => void
  /** Bookmarks a folder and shows it in the Bookmarks tab. */
  onOpenFolder: (path: string) => void
}

/**
 * The search box (Cmd+K): sessions, files, the messages in sessions, folders, branches and settings
 * in one list. Sessions, files, folders, branches and settings are matched here; the messages are
 * searched by the server in the agents' history files. Every word typed must be found.
 */
export function SearchPalette(props: SearchPaletteProps) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent
        showCloseButton={false}
        className="top-[15%] flex max-h-[70vh] translate-y-0 flex-col gap-0 p-0 sm:max-w-xl"
      >
        <DialogTitle className="sr-only">Search</DialogTitle>
        {/* Mounted only while open, so each opening starts with an empty field. */}
        <PaletteBody {...props} />
      </DialogContent>
    </Dialog>
  )
}

function PaletteBody(props: SearchPaletteProps) {
  const { sessions, connected, running, gitBranch, onOpenChange, files, onRequestFiles } = props
  const [query, setQuery] = useState("")
  const [active, setActive] = useState(0)
  const { setTheme } = useTheme()
  const keys = useKeybinds()
  const filesOnly = props.filesOnly === true
  const searchKey = filesOnly ? keys.searchFiles : keys.search
  const listRef = useRef<HTMLDivElement>(null)
  const text = query.trim()
  const words = useMemo(() => text.toLowerCase().split(/\s+/).filter(Boolean), [text])
  const matches = (...fields: Array<string | null | undefined>) => {
    const haystack = fields.filter(Boolean).join("\n").toLowerCase()
    return words.every((word) => haystack.includes(word))
  }
  // The files, asked for again at each opening (the agent may have made some).
  useEffect(() => {
    if (connected) onRequestFiles()
  }, [connected, onRequestFiles])
  const fileHits = useMemo(
    () => (files && text ? searchFiles(files, text, filesOnly ? FILES_ONLY_LIMIT : GROUP_LIMIT, filesOnly ? "both" : "files") : []),
    [files, text, filesOnly]
  )
  const folderHits = useMemo(
    () => (files && text && !filesOnly ? searchFiles(files, text, GROUP_LIMIT, "folders") : []),
    [files, text, filesOnly]
  )

  // The messages: asked from the server once typing pauses; an older answer is dropped.
  const [content, setContent] = useState<{ query: string; hits: ContentHit[] | "failed" } | null>(null)
  useEffect(() => {
    if (filesOnly || text.length < MIN_CONTENT_QUERY) return
    const controller = new AbortController()
    const timer = setTimeout(() => {
      apiFetch(`/api/search?q=${encodeURIComponent(text)}`, { signal: controller.signal })
        .then((response) => (response.ok ? response.json() : Promise.reject(new Error(String(response.status)))))
        .then((body: { hits: ContentHit[] }) => setContent({ query: text, hits: body.hits }))
        .catch((error: unknown) => {
          if (!controller.signal.aborted) setContent({ query: text, hits: "failed" })
          void error
        })
    }, CONTENT_DELAY)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [text, filesOnly])
  const searchingContent = !filesOnly && text.length >= MIN_CONTENT_QUERY && content?.query !== text

  const items = useMemo(() => {
    const close = () => onOpenChange(false)
    const list: Item[] = []
    const toItem =
      (group: string) =>
      (hit: FileHit): Item => ({
        id: `file-${hit.path}`,
        group,
        icon: hit.dir ? <FolderIcon className="size-4" /> : <FileIcon className="size-4" />,
        title: hit.name,
        detail: hit.folder || undefined,
        hint: hit.dir ? "bookmark" : undefined,
        run: () => {
          close()
          if (hit.dir) props.onOpenFolder(hit.path)
          else props.onOpenFile(hit.path)
        },
      })
    // Files only: files and folders in one list. Else files and folders each in a group of their own.
    if (filesOnly) return fileHits.map(toItem("Files and folders"))
    const fileItems = fileHits.map(toItem("Files"))
    const folderItems = folderHits.map(toItem("Folders"))
    const sorted = [...sessions].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    const titleOf = (session: SavedSession) => session.title || "New session"
    const open = (session: SavedSession) => () => {
      close()
      if (connected) props.onOpenSession(session.connectorId, session.id)
    }

    // Sessions: by title, folder, branch and the opening of the last reply.
    const found = text
      ? sorted.filter((s) => matches(titleOf(s), s.cwd, s.branch, s.preview))
      : sorted.slice(0, RECENT_SESSIONS)
    for (const session of found.slice(0, text ? GROUP_LIMIT : RECENT_SESSIONS)) {
      list.push({
        id: `session-${session.connectorId}-${session.id}`,
        group: text ? "Sessions" : "Recent sessions",
        icon: <AgentIcon connectorId={session.connectorId} className="size-4" />,
        title: titleOf(session),
        detail: session.cwd,
        run: open(session),
      })
    }

    // Files of the session's folders, by name and path.
    list.push(...fileItems)

    // Messages in sessions.
    if (text && content?.query === text && content.hits !== "failed") {
      for (const hit of content.hits) {
        const session = sessions.find((s) => s.connectorId === hit.connectorId && s.id === hit.sessionId)
        if (!session) continue
        list.push({
          id: `content-${hit.connectorId}-${hit.sessionId}`,
          group: "In messages",
          icon: <AgentIcon connectorId={session.connectorId} className="size-4" />,
          title: titleOf(session),
          detail: hit.snippet,
          mark: text,
          hint: `${hit.role === "user" ? "You" : "Agent"}${hit.matches > 1 ? ` · ${hit.matches} messages` : ""}`,
          run: open(session),
        })
      }
    }

    if (text) {
      // The project's folders, and those in them.
      list.push(...folderItems)

      // Branches of the open folder.
      const branches = [...props.gitBranches, ...props.gitRemoteBranches]
      for (const branch of branches.filter((b) => matches(b)).slice(0, GROUP_LIMIT)) {
        list.push({
          id: `branch-${branch}`,
          group: "Branches",
          icon: <GitBranchIcon className="size-4" />,
          title: branch,
          hint: branch === gitBranch ? "current" : running ? "wait for the reply" : undefined,
          run: () => {
            close()
            if (branch !== gitBranch && !running) props.onSwitchBranch(branch)
          },
        })
      }
    }

    // Settings: the tabs of the settings dialog and the theme.
    const settings: Item[] = [
      ...SETTINGS_TABS.map(
        (tab): Item => ({
          id: `settings-${tab.id}`,
          group: "Settings",
          icon: <SettingsIcon className="size-4" />,
          title: `Settings: ${tab.name}`,
          words: tab.words,
          run: () => {
            close()
            props.onOpenSettings(tab.id)
          },
        })
      ),
      ...(
        [
          ["system", "System", MonitorIcon],
          ["light", "Light", SunIcon],
          ["dark", "Dark", MoonIcon],
          ["rounded-dark", "Rounded Dark", MoonIcon],
          ["rounded-light", "Rounded Light", SunIcon],
          ["darcula", "Darcula", MoonIcon],
          ["rounded-darcula", "Rounded Darcula", MoonIcon],
          ...EXTRA_THEMES.map((t) => [t.id, t.name, t.base === "dark" ? MoonIcon : SunIcon] as const),
        ] as const
      ).map(
        ([theme, name, Icon]): Item => ({
          id: `theme-${theme}`,
          group: "Settings",
          icon: <Icon className="size-4" />,
          title: `Theme: ${name}`,
          run: () => {
            close()
            setTheme(theme)
          },
        })
      ),
    ]
    if (text) list.push(...settings.filter((item) => matches(item.title, item.words)).slice(0, GROUP_LIMIT))
    else list.push(...settings.filter((item) => item.id === "settings-general"))
    return list
    // matches() depends on `words` only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessions, connected, text, words, content, fileHits, folderHits, filesOnly, running, gitBranch, props.gitBranches, props.gitRemoteBranches])

  const current = Math.min(active, items.length - 1)
  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${current}"]`)?.scrollIntoView({ block: "nearest" })
  }, [current, items])

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "ArrowDown" || (event.ctrlKey && event.key === "n")) {
      event.preventDefault()
      if (items.length) setActive((current + 1) % items.length)
    } else if (event.key === "ArrowUp" || (event.ctrlKey && event.key === "p")) {
      event.preventDefault()
      if (items.length) setActive((current - 1 + items.length) % items.length)
    } else if (event.key === "Enter" && !event.nativeEvent.isComposing) {
      event.preventDefault()
      items[current]?.run()
    }
  }

  const noResults = items.length === 0 && !searchingContent
  return (
    <>
      <div className="flex items-center gap-2 border-b px-3">
        <SearchIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <Input
          autoFocus
          role="combobox"
          aria-expanded
          aria-controls="search-results"
          aria-activedescendant={items[current] ? `search-item-${current}` : undefined}
          aria-label={filesOnly ? "Search files" : "Search sessions, files, messages, folders, branches and settings"}
          placeholder={filesOnly ? "Search files by name…" : "Search sessions, files, messages, folders, branches, settings…"}
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value)
            setActive(0) // the first result is picked again for each text
          }}
          onKeyDown={onKeyDown}
          className="h-11 border-0 bg-transparent px-0 shadow-none focus-visible:ring-0 dark:bg-transparent"
        />
        {searchingContent && <Spinner aria-label="Searching messages" className="size-4 shrink-0" />}
        {searchKey && (
          <kbd className="shrink-0 rounded border px-1.5 py-0.5 font-mono text-xs text-muted-foreground">
            {formatBinding(searchKey)}
          </kbd>
        )}
      </div>
      <div ref={listRef} id="search-results" role="listbox" className="min-h-0 flex-1 overflow-y-auto p-1.5">
        {items.map((item, index) => {
          // Group headings go where the group changes.
          const heading = index === 0 || items[index - 1].group !== item.group ? item.group : null
          return (
            <div key={item.id}>
              {heading && (
                <div role="presentation" className="px-2 pt-2 pb-1 text-xs font-medium text-muted-foreground">
                  {heading}
                </div>
              )}
              <div
                id={`search-item-${index}`}
                role="option"
                aria-selected={index === current}
                data-index={index}
                onMouseMove={() => index !== current && setActive(index)}
                onClick={item.run}
                className={cn(
                  "flex cursor-pointer items-start gap-2.5 rounded-md px-2 py-1.5",
                  index === current && "bg-muted"
                )}
              >
                <span className="mt-0.5 shrink-0 text-muted-foreground">{item.icon}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{item.title}</span>
                  {item.detail && (
                    <span className="block truncate text-xs text-muted-foreground">
                      {item.mark ? <Marked text={item.detail} mark={item.mark} /> : item.detail}
                    </span>
                  )}
                </span>
                {item.hint && (
                  <span className="mt-0.5 max-w-[45%] shrink-0 truncate text-xs text-muted-foreground">
                    {item.hint}
                  </span>
                )}
              </div>
            </div>
          )
        })}
        {text && content?.query === text && content.hits === "failed" && (
          <p role="alert" className="px-2 py-2 text-xs text-destructive">
            The messages could not be searched.
          </p>
        )}
        {noResults && text && <p className="px-2 py-6 text-center text-muted-foreground">Nothing found for “{text}”.</p>}
        {filesOnly && !text && (
          <p className="px-2 py-6 text-center text-muted-foreground">
            {files === null ? "Listing the files…" : "Type a file or folder name, or a part of its path."}
          </p>
        )}
        {filesOnly && files?.truncated && text && (
          <p className="px-2 pb-2 text-xs text-muted-foreground">Only the first 50 000 files are searched.</p>
        )}
      </div>
    </>
  )
}

/** `text` with the first match of `mark` highlighted. */
function Marked({ text, mark }: { text: string; mark: string }) {
  const index = text.toLowerCase().indexOf(mark.toLowerCase())
  if (index === -1) return <>{text}</>
  return (
    <>
      {text.slice(0, index)}
      <mark className="rounded-sm bg-tg-pill font-semibold text-foreground">
        {text.slice(index, index + mark.length)}
      </mark>
      {text.slice(index + mark.length)}
    </>
  )
}
