import { Columns2Icon, XIcon } from "lucide-react"
import { useContext, type ReactNode } from "react"

import { HeaderRow } from "@/components/title-bar"
import { Button } from "@/components/ui/button"
import { ViewerFrameContext } from "@/lib/viewer-frame"

/**
 * The viewer's top row: what it shows. Under it the viewer's bar (ViewerBar) with that view's own
 * buttons (`tools`), the switch between beside the chat and in its place, and the way back to the
 * chat, away from the app's own buttons in the top right corner. `bar={false}`: the view shows a
 * ViewerBar of its own (the file editor, with its save state).
 */
export function ViewerHeader({ children, tools, bar = true }: { children: ReactNode; tools?: ReactNode; bar?: boolean }) {
  const { start, end } = useContext(ViewerFrameContext)
  return (
    <>
      <HeaderRow start={start} end={end}>
        <div className="flex min-w-0 flex-1 items-center gap-2">{children}</div>
      </HeaderRow>
      {bar && <ViewerBar>{tools}</ViewerBar>}
    </>
  )
}

/** The viewer's second row: `start` on the left (a save state), then the view's buttons, split view and close. */
export function ViewerBar({ start, children }: { start?: ReactNode; children?: ReactNode }) {
  const { beside, onBeside, onClose, waiting } = useContext(ViewerFrameContext)
  return (
    <div className="@container flex h-8 shrink-0 items-center gap-2 border-b pr-1.5 pl-3 text-xs text-muted-foreground">
      {start}
      <div className="ml-auto flex shrink-0 items-center gap-1">
        {children && <div className="flex items-center gap-1.5">{children}</div>}
        {children && <span aria-hidden className="mx-1 h-4 w-px bg-border" />}
        {onBeside && (
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="Split view with the chat"
            aria-pressed={beside}
            title={beside ? "Full width, in place of the chat" : "Split view with the chat"}
            onClick={onBeside}
            className="aria-pressed:bg-tg-row-active aria-pressed:text-foreground"
          >
            <Columns2Icon aria-hidden className="size-3.5" />
          </Button>
        )}
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={!beside && waiting ? "Close, the agent waits for your answer" : "Close"}
          title={beside ? "Close (Esc)" : waiting ? "Back to chat: the agent waits for your answer (Esc)" : "Close and go back to the chat (Esc)"}
          onClick={onClose}
          className="relative"
        >
          <XIcon aria-hidden className="size-3.5" />
          {!beside && waiting && <span aria-hidden className="absolute top-0 right-0 size-1.5 rounded-full bg-tg-attention" />}
        </Button>
      </div>
    </div>
  )
}

/** A file in the viewer's top row: its name, then its folder. */
export function ViewerPath({ path }: { path: string }) {
  const slash = path.lastIndexOf("/")
  return (
    <span className="flex min-w-0 items-baseline gap-2" title={path}>
      <span className="min-w-12 shrink truncate font-medium">{path.slice(slash + 1)}</span>
      {slash > 0 && <span className="hidden min-w-0 shrink-[9999] truncate text-xs text-muted-foreground @lg:inline">{path.slice(0, slash)}</span>}
    </span>
  )
}
