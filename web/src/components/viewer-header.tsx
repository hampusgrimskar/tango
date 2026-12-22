import { ArrowLeftIcon, Maximize2Icon, MessageSquareIcon, XIcon } from "lucide-react"
import { useContext, type ReactNode } from "react"

import { HeaderRow } from "@/components/title-bar"
import { Button } from "@/components/ui/button"
import { ViewerFrameContext } from "@/lib/viewer-frame"

/**
 * The viewer's top row: what it shows, that view's own buttons (`tools`), then the switch between
 * beside the chat and in its place, and the way back to the chat.
 */
export function ViewerHeader({ children, tools }: { children: ReactNode; tools?: ReactNode }) {
  const { start, end, beside, onBeside, onClose, waiting } = useContext(ViewerFrameContext)
  return (
    <HeaderRow start={start} end={end}>
      <div className="flex min-w-0 flex-1 items-center gap-2">{children}</div>
      <div className="no-drag flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
        {tools && <div className="mr-1 flex items-center gap-1.5">{tools}</div>}
        {onBeside && (
          <Button
            variant="ghost"
            size="sm"
            aria-label={beside ? "Full width" : "Side by side with the chat"}
            title={beside ? "Full width, in place of the chat" : "Show it side by side with the chat"}
            onClick={onBeside}
          >
            {beside ? <Maximize2Icon aria-hidden /> : <MessageSquareIcon aria-hidden />}
            <span className="hidden @lg:inline">{beside ? "Full width" : "Side by side"}</span>
          </Button>
        )}
        <Button
          variant="ghost"
          size="sm"
          aria-label={beside ? "Close" : waiting ? "Back to chat, the agent waits for your answer" : "Back to chat"}
          title={beside ? "Close (Esc)" : waiting ? "The agent waits for your answer (Esc)" : "Back to chat (Esc)"}
          onClick={onClose}
        >
          {beside ? <XIcon aria-hidden /> : <ArrowLeftIcon aria-hidden />}
          {!beside && <span className="hidden @lg:inline">Back to chat</span>}
          {!beside && waiting && <span aria-hidden className="size-1.5 rounded-full bg-tg-attention" />}
        </Button>
      </div>
    </HeaderRow>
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
