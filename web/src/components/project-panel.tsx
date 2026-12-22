import { useEffect, type ReactNode } from "react"
import { FolderGit2Icon, FolderIcon, FolderPlusCornerIcon, GitBranchIcon, HouseIcon, Link2Icon, Link2OffIcon, SquareTerminalIcon } from "lucide-react"

import { useAddFolder } from "@/components/add-folder"
import { MiddleTruncate } from "@/components/middle-truncate"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import type { Project, ProjectFolder } from "@/lib/agent"
import { ownWorktrees } from "@/lib/terminal-places"
import { cn } from "@/lib/utils"

const nameOf = (path: string) => path.split("/").filter(Boolean).pop() || path

/** An icon button that says what it does in a tooltip. `blocked`: it does nothing, and `hint` says why. */
function IconAction({
  label,
  hint,
  blocked = false,
  onClick,
  children,
}: {
  label: string
  hint: string
  blocked?: boolean
  onClick: () => void
  children: ReactNode
}) {
  return (
    // The pointer goes through the tooltip, to the row under it.
    <Tooltip disableHoverablePopup>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={label}
            // Not `disabled`: that would hide the tooltip with the reason.
            aria-disabled={blocked || undefined}
            className={cn("shrink-0 text-muted-foreground", blocked && "cursor-default opacity-50 hover:bg-transparent hover:text-muted-foreground")}
            onClick={blocked ? undefined : onClick}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipContent side="bottom">{hint}</TooltipContent>
    </Tooltip>
  )
}

/**
 * The side panel's Project view: the project's folder and the folders linked to it, with the
 * repositories under them. A linked folder can be removed (nothing is deleted) and more added;
 * every row opens a terminal there, except the folder Tango made for the project.
 */
export function ProjectPanel({
  project,
  entries,
  onRequest,
  onAdd,
  onRemove,
  onTerminal,
}: {
  /** Undefined: the session's folder belongs to no project, so nothing can be added. */
  project: Project | undefined
  /** Null while they load. */
  entries: ProjectFolder[] | null
  onRequest: () => void
  onAdd: (id: string, path: string) => void
  onRemove: (id: string, path: string) => void
  onTerminal: (entry: ProjectFolder) => void
}) {
  const add = useAddFolder(project ?? null, onAdd)
  const linkedFolders = project?.folders.join("\n")
  // The project changes before the server's new list arrives: an unlinked folder's rows go at once.
  const rows = entries?.filter((e) => !project || e.folder === project.root || project.folders.includes(e.folder)) ?? null
  const separate = ownWorktrees(rows ?? [])
  // On showing, when the project's folders change, and on coming back to the window (a branch may
  // have been switched elsewhere).
  useEffect(() => {
    onRequest()
    window.addEventListener("focus", onRequest)
    return () => window.removeEventListener("focus", onRequest)
  }, [onRequest, linkedFolders])

  return (
    <section aria-label="Project" className="flex h-full w-full min-w-0 flex-col overflow-hidden">
      <header className="flex h-8 shrink-0 items-center gap-2 border-b pr-1 pl-3">
        <span className="min-w-0 flex-1 truncate font-medium">{project?.name ?? "Project"}</span>
        {project && (
          <IconAction label="Add folder" hint="Add a folder or repository" onClick={add.start}>
            <FolderPlusCornerIcon />
          </IconAction>
        )}
      </header>
      {rows === null ? (
        <p className="px-3 py-2 text-xs text-muted-foreground">Loading folders…</p>
      ) : (
        <ul aria-label="Project folders and repositories" className="min-h-0 flex-1 overflow-y-auto py-1 text-sm">
          {rows.map((entry) => {
            const Icon = entry.repo ? FolderGit2Icon : FolderIcon
            const name = nameOf(entry.nested ? entry.path : entry.folder)
            // As in the terminals' tabs: amber is not a worktree Tango made for the session.
            const color = separate.has(entry.folder) ? "text-muted-foreground" : "text-tg-attention-text"
            const linked = !entry.nested && project?.folders.includes(entry.folder) === true
            return (
              <li
                key={`${entry.folder}\n${entry.path}`}
                className={cn("flex h-7 min-w-0 items-center gap-0.5 pr-1 pl-3 hover:bg-tg-side-hover", entry.nested && "pl-7")}
              >
                <span className="flex min-w-0 flex-1 items-center gap-1.5" title={entry.path}>
                  <Icon className={cn("size-4 shrink-0", color)} aria-hidden />
                  <MiddleTruncate text={name} />
                  {entry.repo && (
                    <span className={cn("ml-1 flex max-w-2/5 shrink-0 items-center gap-1 text-xs", color)}>
                      <GitBranchIcon className="size-3 shrink-0" aria-hidden />
                      <span className="truncate">{entry.branch ?? "No commit"}</span>
                      {entry.worktree && <span className="shrink-0">· worktree</span>}
                    </span>
                  )}
                </span>
                {project?.own && entry.folder === project.root ? (
                  // Tango made it for its own files: not a place for the user to work.
                  <span className="size-6 shrink-0" aria-hidden />
                ) : (
                  <IconAction label={`Open ${name} in terminal`} hint="Open in terminal" onClick={() => onTerminal(entry)}>
                    <SquareTerminalIcon />
                  </IconAction>
                )}
                {linked ? (
                  <IconAction
                    label={`Unlink ${name}`}
                    hint="Unlink from the project (nothing is deleted)"
                    onClick={() => project && onRemove(project.id, entry.folder)}
                  >
                    {/* Linked; what a click does shows on hover and keyboard focus. */}
                    <Link2Icon className="group-hover/button:hidden group-focus-visible/button:hidden" />
                    <Link2OffIcon className="hidden group-hover/button:block group-focus-visible/button:block" />
                  </IconAction>
                ) : entry.nested ? (
                  // Not linked itself. Keeps the terminal buttons in one column.
                  <span className="size-6 shrink-0" aria-hidden />
                ) : (
                  <IconAction label={`${name} is the project's root`} hint="Project root: sessions start here" blocked onClick={() => {}}>
                    <HouseIcon />
                  </IconAction>
                )}
              </li>
            )
          })}
        </ul>
      )}
      {add.dialogs}
    </section>
  )
}
