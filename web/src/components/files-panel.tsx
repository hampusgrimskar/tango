import { useEffect, useMemo, useRef, useState } from "react"
import {
  AtSignIcon,
  ChevronRightIcon,
  CopyIcon,
  ExternalLinkIcon,
  FileIcon,
  FilePlusCornerIcon,
  FolderIcon,
  FolderOpenIcon,
  FolderPlusCornerIcon,
  FolderSearchIcon,
  LinkIcon,
  PencilIcon,
  RefreshCwIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
} from "@/components/ui/dropdown-menu"
import type { DirListing, RepoInfo, WorkFile } from "@/lib/agent"
import { cn } from "@/lib/utils"

/** A top folder of the tree: the project's own folder, or one linked to it. */
export interface TreeRoot {
  path: string
  label: string
  /**
   * The project's own folder, Tango's (sessions start in it): shown as "Project files", without
   * Tango's own files, and only when something else is in it (a file the agent wrote there).
   */
  own: boolean
}

/** Tango's files in a project's own folder (server/src/project-files.ts): not shown. */
const TANGO_FILES = new Set([".tango", "CLAUDE.md", ".claude"])

interface FilesPanelProps {
  roots: TreeRoot[]
  listings: Record<string, DirListing>
  /** Asks for a folder's entries; they arrive in `listings`. */
  onList: (path: string) => void
  /** The agent's files outside git (their marks); files in a repository get git's from `repos`. */
  files: WorkFile[]
  repos: RepoInfo[]
  /** Opens a file in a tab: the preview one, or one of its own (`keep`, a double click). */
  onOpen: (path: string, keep: boolean) => void
  /** The file shown in a tab now, if any. */
  shown: string | null
  /** Adds "@file" to the prompt. */
  onMention: (text: string) => void
  cwd: string | null
  /** A new empty file or folder called `name` in the folder `parent`. */
  onCreate: (parent: string, name: string, dir: boolean) => void
  /** Moves a file or folder into the folder `to`. */
  onMove: (path: string, to: string) => void
  /** A new name for a file or folder, in its folder. */
  onRename: (path: string, name: string) => void
  /** Moves a file or folder to the Trash. */
  onTrash: (path: string) => void
  /** Looks at git again, quietly: the panel calls it with the folders' lists when the window gets the focus. */
  onPoll: () => void
  /** Why the last create, move or trash was refused; `n` is new for each answer. */
  opError: { n: number; message: string } | null
}

type Mark = "new" | "changed" | "read"

/** How a mark shows: a letter, as in VS Code, and what it means. */
const MARKS: Record<Mark, { letter: string; className: string; title: string }> = {
  new: { letter: "A", className: "text-tg-diff-add", title: "New" },
  changed: { letter: "M", className: "text-tg-text-faint", title: "Changed" },
  read: { letter: "R", className: "text-muted-foreground", title: "Read by the agent" },
}

/** "@path" for the prompt: relative to the working folder when in it; quoted with spaces. */
function mentionOf(file: string, cwd: string | null) {
  const relative = cwd && file.startsWith(cwd + "/") ? file.slice(cwd.length + 1) : file
  return /\s/.test(relative) ? `@"${relative}"` : `@${relative}`
}

const join = (dir: string, name: string) => (dir.endsWith("/") ? dir + name : `${dir}/${name}`)
const dirname = (file: string) => file.slice(0, file.lastIndexOf("/")) || "/"

const isMac = /Mac|iPhone|iPad/.test(navigator.platform)

/** One line of the tree as it is shown, in order: what the arrow keys move over. */
interface Item {
  path: string
  dir: boolean
  depth: number
  /** The folder it is in; null for a root. */
  parent: string | null
  root: boolean
}

/** What a context menu is about: a row, or the empty part of the tree (null). */
interface Target {
  path: string
  dir: boolean
  root: boolean
}

/**
 * The Files panel: a tree of the project's folders, the project's own and the linked ones. A
 * folder's entries are asked for when it is opened, and again after each change the agent or git
 * reports. Everything shows (git-ignored files too) but .git and .DS_Store. Files get marks: git's
 * (new, changed) in a repository, the agent's (written, read) outside git; a folder with marked
 * files in it is marked too. A file opens in a tab: one click the preview tab, a double click its own.
 *
 * It works like a file tree: arrow keys move, Right and Left open and close a folder or step into
 * and out of it, Home and End jump, Enter (F2 elsewhere than macOS) renames, Cmd+Backspace
 * (Delete) moves to the Trash, Cmd+Down (Enter) opens. The context menu has all of it.
 */
export function FilesPanel({ roots, listings, onList, files, repos, onOpen, shown, onMention, cwd, onCreate, onMove, onRename, onTrash, onPoll, opError }: FilesPanelProps) {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(roots.map((r) => r.path)))
  /** The row with the keyboard focus (the one Tab stops at). */
  const [focused, setFocused] = useState<string | null>(null)
  /** The name field of a new file or folder, in this folder. */
  const [creating, setCreating] = useState<{ parent: string; dir: boolean } | null>(null)
  /** The row whose name is being changed. */
  const [renaming, setRenaming] = useState<string | null>(null)
  /** The context menu: where, about what, and whether it is open (it keeps its place while it closes). */
  const [menu, setMenu] = useState<{ x: number; y: number; target: Target | null; open: boolean } | null>(null)
  /** What is being dragged, and the folder it would drop into. */
  const [dragging, setDragging] = useState<string | null>(null)
  const [dropTarget, setDropTarget] = useState<string | null>(null)
  const [dismissedError, setDismissedError] = useState(0)
  const rowRefs = useRef(new Map<string, HTMLButtonElement>())
  /** The row to give the focus once it is in the tree (after a rename, a trash, a name field). */
  const pendingFocus = useRef<string | null>(null)
  /** What a menu item does once the menu has closed (a name field would lose the focus to the closing menu). */
  const afterMenu = useRef<(() => void) | null>(null)
  // A root that is new (a folder linked meanwhile) starts open.
  const rootKey = roots.map((r) => r.path).join("\n")
  const [knownRoots, setKnownRoots] = useState(rootKey)
  if (knownRoots !== rootKey) {
    const before = new Set(knownRoots.split("\n"))
    setKnownRoots(rootKey)
    setExpanded((prev) => new Set([...prev, ...roots.map((r) => r.path).filter((p) => !before.has(p))]))
  }

  const marks = useMemo(() => {
    const byPath = new Map<string, Mark>()
    for (const repo of repos) {
      for (const change of repo.changes) {
        if (change.status === "D") continue
        byPath.set(join(repo.root, change.path), change.status === "A" || change.status === "?" ? "new" : "changed")
      }
    }
    for (const file of files) {
      if (!file.exists || byPath.has(file.path)) continue
      if (file.written) byPath.set(file.path, file.created ? "new" : "changed")
      else if (file.read) byPath.set(file.path, "read")
    }
    // The folders above a new or changed file (a read one does not mark them).
    const folders = new Set<string>()
    for (const [file, mark] of byPath) {
      if (mark === "read") continue
      for (let dir = file.slice(0, file.lastIndexOf("/")); dir.length > 1; dir = dir.slice(0, dir.lastIndexOf("/"))) {
        if (folders.has(dir)) break
        folders.add(dir)
      }
    }
    return { byPath, folders }
  }, [files, repos])

  // The open folders not listed yet are asked for.
  useEffect(() => {
    for (const dir of expanded) if (!listings[dir]) onList(dir)
  }, [expanded, listings, onList])
  // After a change the agent or git reports, the open folders are listed again.
  const changeKey = useMemo(
    () => JSON.stringify([files.map((f) => [f.path, f.mtime, f.exists]), repos.map((r) => [r.root, r.changes.map((c) => c.path)])]),
    [files, repos]
  )
  const expandedRef = useRef(expanded)
  useEffect(() => {
    expandedRef.current = expanded
  }, [expanded])
  const listedKey = useRef(changeKey)
  useEffect(() => {
    if (changeKey === listedKey.current) return
    listedKey.current = changeKey
    for (const dir of expandedRef.current) onList(dir)
  }, [changeKey, onList])
  // The server tells of changes in the project's folders as they happen (also those made by git or
  // another program). A watcher can miss some (a network disk), so the window getting the focus
  // looks again too.
  useEffect(() => {
    const look = () => {
      for (const dir of expandedRef.current) onList(dir)
      onPoll()
    }
    window.addEventListener("focus", look)
    return () => window.removeEventListener("focus", look)
  }, [onList, onPoll])
  // The focus goes to the row asked for as soon as it is in the tree.
  useEffect(() => {
    const path = pendingFocus.current
    const row = path ? rowRefs.current.get(path) : undefined
    if (path && row) {
      pendingFocus.current = null
      row.focus()
    }
  })

  const toggle = (dir: string) =>
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(dir)) next.delete(dir)
      else next.add(dir)
      return next
    })
  const refresh = () => {
    for (const dir of expanded) onList(dir)
  }

  const ownKey = roots.filter((r) => r.own).map((r) => r.path).join("\n")
  const ownRoots = useMemo(() => new Set(ownKey ? ownKey.split("\n") : []), [ownKey])
  /** A folder's entries as the tree shows them: in a project's own folder, without Tango's files. */
  const entriesOf = (dir: string) => {
    const entries = listings[dir]?.entries ?? []
    return ownRoots.has(dir) ? entries.filter((e) => !TANGO_FILES.has(e.name)) : entries
  }
  // A project's own folder is asked for (whether something is in it) even while it is not shown.
  useEffect(() => {
    for (const dir of ownRoots) if (!listings[dir]) onList(dir)
  }, [ownRoots, listings, onList])

  /** The rows in the order they are shown. */
  const visibleItems = (): Item[] => {
    const out: Item[] = []
    const walk = (dir: string, depth: number) => {
      for (const entry of entriesOf(dir)) {
        const full = join(dir, entry.name)
        out.push({ path: full, dir: entry.dir, depth, parent: dir, root: false })
        if (entry.dir && expanded.has(full)) walk(full, depth + 1)
      }
    }
    for (const root of roots) {
      // The project's own folder: only with something of its own in it.
      if (root.own && entriesOf(root.path).length === 0) continue
      out.push({ path: root.path, dir: true, depth: 0, parent: null, root: true })
      if (expanded.has(root.path)) walk(root.path, 1)
    }
    return out
  }
  const items = visibleItems()
  /** Tab stops at the focused row, else the first one. */
  const tabStop = items.some((i) => i.path === focused) ? focused : (items[0]?.path ?? null)

  const startCreate = (parent: string, dir: boolean) => {
    setExpanded((prev) => new Set([...prev, parent]))
    setCreating({ parent, dir })
  }
  /** The folder the header's buttons make things in: the focused row's, or the one it is in; else the shown file's. */
  const targetDir = () => {
    const item = items.find((i) => i.path === focused)
    if (item) return item.dir ? item.path : dirname(item.path)
    return (shown ? dirname(shown) : null) ?? items.find((i) => i.root)?.path ?? roots[0]?.path ?? null
  }
  const activate = (item: Item) => {
    if (item.dir) toggle(item.path)
    else onOpen(item.path, false)
  }
  /** Where the focus goes when `item` is gone: the next row in its folder, else the one before it in the folder, else the folder. */
  const neighbour = (item: Item) => {
    const i = items.indexOf(item)
    const after = items.slice(i + 1).find((x) => x.depth <= item.depth)
    if (after && after.parent === item.parent) return after.path
    const before = items.slice(0, i).reverse().find((x) => x.parent === item.parent)
    return before?.path ?? item.parent
  }
  const trash = (item: Item) => {
    pendingFocus.current = neighbour(item)
    onTrash(item.path)
  }
  const focusRow = (path: string) => {
    setFocused(path)
    rowRefs.current.get(path)?.focus()
  }

  const onTreeKeyDown = (e: React.KeyboardEvent<HTMLUListElement>) => {
    const target = e.target as HTMLElement
    if (target.tagName === "INPUT") return
    const path = target.closest<HTMLElement>("[data-path]")?.dataset.path
    const item = items.find((i) => i.path === path)
    if (!item) return
    const i = items.indexOf(item)
    const go = (to: Item | undefined) => {
      if (!to) return
      e.preventDefault()
      focusRow(to.path)
    }
    const plain = !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey
    if (e.key === "ArrowDown") {
      if (isMac && e.metaKey) {
        e.preventDefault()
        activate(item)
      } else if (plain) go(items[i + 1])
    } else if (e.key === "ArrowUp" && plain) go(items[i - 1])
    else if (e.key === "Home" && plain) go(items[0])
    else if (e.key === "End" && plain) go(items[items.length - 1])
    else if (e.key === "ArrowRight" && plain && item.dir) {
      if (!expanded.has(item.path)) {
        e.preventDefault()
        toggle(item.path)
      } else if (items[i + 1]?.parent === item.path) go(items[i + 1])
    } else if (e.key === "ArrowLeft" && plain) {
      if (item.dir && expanded.has(item.path)) {
        e.preventDefault()
        toggle(item.path)
      } else go(items.find((x) => x.path === item.parent))
    } else if (e.key === "Enter" && isMac && plain && !item.root) {
      e.preventDefault()
      setRenaming(item.path)
    } else if (e.key === "F2" && !item.root) {
      e.preventDefault()
      setRenaming(item.path)
    } else if ((e.key === "Delete" || (isMac && e.metaKey && e.key === "Backspace")) && !item.root) {
      e.preventDefault()
      trash(item)
    }
  }

  const openMenu = (e: React.MouseEvent, target: Target | null) => {
    e.preventDefault()
    e.stopPropagation()
    if (target) setFocused(target.path)
    setMenu({ x: e.clientX, y: e.clientY, target, open: true })
  }
  /** A menu item's action: run when the menu has closed. */
  const choose = (action: () => void) => {
    afterMenu.current = action
    setMenu((prev) => (prev ? { ...prev, open: false } : prev))
  }

  /** A folder takes what is dragged, unless that is in it already, is it, or holds it. */
  const canDrop = (target: string) => dragging !== null && target !== dragging && !target.startsWith(dragging + "/") && dirname(dragging) !== target
  const dropOn = (target: string) => ({
    dropTarget: dropTarget === target,
    onDragOver: (e: React.DragEvent) => {
      if (!canDrop(target)) return
      e.preventDefault()
      e.dataTransfer.dropEffect = "move"
      setDropTarget(target)
    },
    onDragLeave: () => setDropTarget((prev) => (prev === target ? null : prev)),
    onDrop: (e: React.DragEvent) => {
      e.preventDefault()
      if (dragging !== null && canDrop(target)) onMove(dragging, target)
      setDragging(null)
      setDropTarget(null)
    },
  })
  const dragOf = (path: string) => ({
    onDragStart: (e: React.DragEvent) => {
      e.dataTransfer.setData("text/plain", path)
      e.dataTransfer.effectAllowed = "move"
      setDragging(path)
    },
    onDragEnd: () => {
      setDragging(null)
      setDropTarget(null)
    },
  })

  /** What every row has: where the arrow keys and the menu find it. */
  const rowProps = (path: string, dir: boolean, root: boolean) => ({
    path,
    tabIndex: path === tabStop ? 0 : -1,
    buttonRef: (el: HTMLButtonElement | null) => {
      if (el) rowRefs.current.set(path, el)
      else rowRefs.current.delete(path)
    },
    onFocus: () => setFocused(path),
    onContextMenu: (e: React.MouseEvent) => openMenu(e, { path, dir, root }),
  })

  /** The name field that replaces a row while it is renamed. */
  const renameField = (full: string, name: string, depth: number, dir: boolean) => (
    <NameField
      depth={depth}
      dir={dir}
      initial={name}
      label={`New name of ${name}`}
      onSubmit={(next) => {
        pendingFocus.current = join(dirname(full), next.trim())
        setRenaming(null)
        onRename(full, next)
      }}
      onCancel={() => {
        pendingFocus.current = full
        setRenaming(null)
      }}
    />
  )

  const renderDir = (dir: string, depth: number): React.ReactNode => {
    const listing = listings[dir]
    if (!listing) return <Hint depth={depth}>Loading…</Hint>
    if (listing.error) return <Hint depth={depth} error>{listing.error}</Hint>
    const adding = creating?.parent === dir ? creating : null
    if (entriesOf(dir).length === 0 && !adding) return <Hint depth={depth}>Empty</Hint>
    return (
      <>
        {adding && (
          <li role="none">
            <NameField
              depth={depth}
              dir={adding.dir}
              initial=""
              label={adding.dir ? "Name of the new folder" : "Name of the new file"}
              onSubmit={(name) => {
                setCreating(null)
                onCreate(dir, name, adding.dir)
              }}
              onCancel={() => setCreating(null)}
            />
          </li>
        )}
        {entriesOf(dir).map((entry) => {
          const full = join(dir, entry.name)
          if (entry.dir) {
            const open = expanded.has(full)
            return (
              <li key={full} role="none">
                {renaming === full ? (
                  renameField(full, entry.name, depth, true)
                ) : (
                  <Row
                    {...rowProps(full, true, false)}
                    depth={depth}
                    label={entry.name}
                    title={full}
                    folder={{ open, onToggle: () => toggle(full) }}
                    link={entry.link}
                    mark={marks.folders.has(full) ? "changed" : null}
                    dot
                    drag={dragOf(full)}
                    drop={dropOn(full)}
                  />
                )}
                {open && <ul role="group">{renderDir(full, depth + 1)}</ul>}
              </li>
            )
          }
          return (
            <li key={full} role="none">
              {renaming === full ? (
                renameField(full, entry.name, depth, false)
              ) : (
                <Row
                  {...rowProps(full, false, false)}
                  depth={depth}
                  label={entry.name}
                  title={full}
                  link={entry.link}
                  mark={marks.byPath.get(full) ?? null}
                  selected={full === shown}
                  onOpen={(keep) => onOpen(full, keep)}
                  drag={dragOf(full)}
                />
              )}
            </li>
          )
        })}
        {listing.truncated && <Hint depth={depth}>More entries are not shown.</Hint>}
      </>
    )
  }

  const target = menu?.target ?? null
  const desktop = window.tangoDesktop
  /** The folder a "New file" or "New folder" of the menu is for. */
  const menuDir = target ? (target.dir ? target.path : dirname(target.path)) : targetDir()
  const anchor = menu ? { getBoundingClientRect: () => DOMRect.fromRect({ x: menu.x, y: menu.y, width: 0, height: 0 }) } : undefined
  const item = target ? items.find((i) => i.path === target.path) : undefined

  return (
    <section aria-label="Files" className="flex h-full w-full min-w-0 flex-col overflow-hidden">
      <header className="flex items-center gap-2 border-b py-1 pr-1 pl-3">
        <span className="font-medium">Files</span>
        <Button
          variant="ghost"
          size="icon-xs"
          className="ml-auto"
          aria-label="New file"
          title="New file"
          onClick={() => {
            const dir = targetDir()
            if (dir) startCreate(dir, false)
          }}
        >
          <FilePlusCornerIcon />
        </Button>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="New folder"
          title="New folder"
          onClick={() => {
            const dir = targetDir()
            if (dir) startCreate(dir, true)
          }}
        >
          <FolderPlusCornerIcon />
        </Button>
        <Button variant="ghost" size="icon-xs" aria-label="Refresh" title="List the open folders again" onClick={refresh}>
          <RefreshCwIcon />
        </Button>
      </header>
      {opError && opError.n !== dismissedError && (
        <p role="alert" className="flex items-start gap-1 border-b bg-muted py-1 pr-1 pl-3 text-xs text-destructive">
          <span className="min-w-0 flex-1">{opError.message}</span>
          <Button variant="ghost" size="icon-xs" aria-label="Dismiss" onClick={() => setDismissedError(opError.n)}>
            <XIcon />
          </Button>
        </p>
      )}
      <ul
        role="tree"
        aria-label="Project files"
        className="min-h-0 flex-1 overflow-y-auto py-1 text-sm"
        onKeyDown={onTreeKeyDown}
        onContextMenu={(e) => openMenu(e, null)}
      >
        {roots.map((root) => {
          // The project's own folder: only with something of its own in it.
          if (root.own && entriesOf(root.path).length === 0) return null
          const open = expanded.has(root.path)
          return (
            <li key={root.path} role="none">
              <Row
                {...rowProps(root.path, true, true)}
                depth={0}
                label={root.label}
                title={root.own ? `${root.path} (the project's own folder, Tango's: files written here)` : root.path}
                folder={{ open, onToggle: () => toggle(root.path) }}
                mark={marks.folders.has(root.path) ? "changed" : null}
                dot
                root
                drop={dropOn(root.path)}
              />
              {open && <ul role="group">{renderDir(root.path, 1)}</ul>}
            </li>
          )
        })}
      </ul>
      <DropdownMenu
        open={menu?.open ?? false}
        onOpenChange={(open) => {
          if (!open) setMenu((prev) => (prev ? { ...prev, open: false } : prev))
        }}
        onOpenChangeComplete={(open) => {
          if (open) return
          const action = afterMenu.current
          afterMenu.current = null
          action?.()
        }}
      >
        <DropdownMenuContent anchor={anchor} side="bottom" align="start" sideOffset={0} className="w-60">
          {target && !target.dir && (
            <>
              <DropdownMenuItem onClick={() => choose(() => onOpen(target.path, false))}>
                <FileIcon /> Open
              </DropdownMenuItem>
              <DropdownMenuSeparator />
            </>
          )}
          {(!target || target.dir) && menuDir && (
            <>
              <DropdownMenuItem onClick={() => choose(() => startCreate(menuDir, false))}>
                <FilePlusCornerIcon /> New file…
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => choose(() => startCreate(menuDir, true))}>
                <FolderPlusCornerIcon /> New folder…
              </DropdownMenuItem>
            </>
          )}
          {target && !target.root && item && (
            <>
              {target.dir && <DropdownMenuSeparator />}
              <DropdownMenuItem onClick={() => choose(() => setRenaming(target.path))}>
                <PencilIcon /> Rename
                <DropdownMenuShortcut>{isMac ? "↩" : "F2"}</DropdownMenuShortcut>
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => choose(() => trash(item))}>
                <Trash2Icon /> Delete
                <DropdownMenuShortcut>{isMac ? "⌘⌫" : "Del"}</DropdownMenuShortcut>
              </DropdownMenuItem>
            </>
          )}
          {target && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => choose(() => onMention(mentionOf(target.path, cwd)))}>
                <AtSignIcon /> Mention in the prompt
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => choose(() => void navigator.clipboard.writeText(target.path))}>
                <CopyIcon /> Copy the path
              </DropdownMenuItem>
              {desktop?.openPath && !target.dir && (
                <DropdownMenuItem onClick={() => choose(() => void desktop.openPath?.(target.path))}>
                  <ExternalLinkIcon /> Open with the default app
                </DropdownMenuItem>
              )}
              {desktop?.showItemInFolder && (
                <DropdownMenuItem onClick={() => choose(() => void desktop.showItemInFolder?.(target.path))}>
                  <FolderSearchIcon /> {isMac ? "Reveal in Finder" : "Show in the folder"}
                </DropdownMenuItem>
              )}
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </section>
  )
}

function Hint({ depth, error, children }: { depth: number; error?: boolean; children: React.ReactNode }) {
  return (
    <li role="none" className={cn("py-0.5 pr-2 text-xs", error ? "text-destructive" : "text-muted-foreground")} style={{ paddingLeft: 12 + depth * 14 + 18 }}>
      {children}
    </li>
  )
}

/**
 * The field for the name of a new file or folder, or the new name of a row (`initial`, its name
 * up to the extension selected). Enter and leaving the field keep what was typed, Escape drops
 * it; a name that is empty or unchanged is dropped.
 */
function NameField({
  depth,
  dir,
  initial,
  label,
  onSubmit,
  onCancel,
}: {
  depth: number
  dir: boolean
  initial: string
  label: string
  onSubmit: (name: string) => void
  onCancel: () => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const done = useRef(false)
  const Icon = dir ? FolderIcon : FileIcon
  useEffect(() => {
    const el = input.current
    if (!el) return
    el.focus()
    const dot = initial.lastIndexOf(".")
    el.setSelectionRange(0, !dir && dot > 0 ? dot : initial.length)
  }, [initial, dir])
  const finish = (keep: boolean) => {
    if (done.current) return
    done.current = true
    const value = input.current?.value ?? ""
    if (keep && value.trim() !== "" && value !== initial) onSubmit(value)
    else onCancel()
  }
  return (
    <div className="flex h-6 items-center gap-1 pr-2" style={{ paddingLeft: 8 + depth * 14 }}>
      <span aria-hidden className="w-3.5 shrink-0" />
      <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <input
        ref={input}
        defaultValue={initial}
        aria-label={label}
        spellCheck={false}
        className="h-5 min-w-0 flex-1 rounded-sm border border-ring bg-background px-1 text-sm text-foreground outline-none"
        onKeyDown={(e) => {
          e.stopPropagation()
          if (e.key === "Enter") {
            if (e.currentTarget.value.trim() !== "") finish(true)
          } else if (e.key === "Escape") finish(false)
        }}
        onBlur={() => finish(true)}
      />
    </div>
  )
}

/** One line of the tree: a folder (opens and closes) or a file (opens in a tab). */
function Row({
  path,
  tabIndex,
  buttonRef,
  onFocus,
  onContextMenu,
  depth,
  label,
  title,
  folder,
  link,
  mark,
  dot,
  root,
  selected,
  onOpen,
  drag,
  drop,
}: {
  path: string
  tabIndex: number
  buttonRef: (el: HTMLButtonElement | null) => void
  onFocus: () => void
  onContextMenu: (e: React.MouseEvent) => void
  depth: number
  label: string
  title: string
  folder?: { open: boolean; onToggle: () => void }
  link?: boolean
  mark: Mark | null
  /** A folder's mark is a dot: something in it changed. */
  dot?: boolean
  root?: boolean
  selected?: boolean
  onOpen?: (keep: boolean) => void
  /** The row can be dragged (to a folder). */
  drag?: { onDragStart: (e: React.DragEvent) => void; onDragEnd: () => void }
  /** The row takes what is dragged onto it (a folder). */
  drop?: { dropTarget: boolean; onDragOver: (e: React.DragEvent) => void; onDragLeave: () => void; onDrop: (e: React.DragEvent) => void }
}) {
  const style = mark ? MARKS[mark] : null
  const Icon = folder ? (folder.open ? FolderOpenIcon : FolderIcon) : FileIcon
  return (
    <div
      className={cn("flex items-center", drop?.dropTarget && "bg-tg-row-active ring-1 ring-tg-text-faint ring-inset")}
      draggable={drag ? true : undefined}
      onDragStart={drag?.onDragStart}
      onDragEnd={drag?.onDragEnd}
      onDragOver={drop?.onDragOver}
      onDragLeave={drop?.onDragLeave}
      onDrop={drop?.onDrop}
    >
      <button
        ref={buttonRef}
        type="button"
        role="treeitem"
        data-path={path}
        tabIndex={tabIndex}
        aria-expanded={folder ? folder.open : undefined}
        aria-selected={selected ? true : undefined}
        aria-label={label}
        title={title}
        onFocus={onFocus}
        onContextMenu={onContextMenu}
        onClick={() => (folder ? folder.onToggle() : onOpen?.(false))}
        onDoubleClick={() => (folder ? undefined : onOpen?.(true))}
        className={cn(
          "flex h-8 w-full min-w-0 items-center gap-1 pr-2 text-left outline-none hover:bg-tg-side-hover focus:bg-tg-side-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50",
          selected && "bg-tg-side-selected",
          root && "font-medium"
        )}
        style={{ paddingLeft: 8 + depth * 14 }}
      >
        {folder ? (
          <ChevronRightIcon
            aria-hidden
            className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none", folder.open && "rotate-90")}
          />
        ) : (
          <span aria-hidden className="w-3.5 shrink-0" />
        )}
        <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <span className={cn("min-w-0 truncate", style && !dot && style.className)}>{label}</span>
        {link && <LinkIcon aria-label="Link" className="size-3 shrink-0 text-muted-foreground" />}
        {style && (
          <span className={cn("ml-auto shrink-0 pl-2", style.className)} title={dot ? "Has changes" : style.title}>
            {dot ? <span aria-label="Has changes" className="inline-block size-1.5 rounded-full bg-current align-middle" /> : <span aria-label={style.title} className="font-mono text-xs">{style.letter}</span>}
          </span>
        )}
      </button>
    </div>
  )
}
