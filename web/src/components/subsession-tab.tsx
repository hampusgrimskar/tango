import { Undo2Icon } from "lucide-react"
import { useState } from "react"

import { AgentIcon } from "@/components/agent-icon"
import { PromptTab } from "@/components/prompt-tab"
import { SubsessionSummary } from "@/components/subsession-summary"
import { Spinner } from "@/components/ui/spinner"
import type { SavedSession } from "@/lib/agent"
import type { TabFold } from "@/lib/fold-tabs"
import { useClock } from "@/lib/use-now"
import { timeAgo } from "@/lib/utils"

/**
 * A tab on the prompt box, in a session with subsessions and in those: it shows what the subsessions
 * do and lists the other sessions of the family, to open one. In a subsession the main session is on top.
 */
export function SubsessionTab({
  sessions,
  openId,
  onOpen,
  fold,
}: {
  sessions: SavedSession[]
  openId: string
  onOpen: (session: SavedSession) => void
  fold: TabFold
}) {
  const [expanded, setExpanded] = useState(false)
  const open = sessions.find((s) => s.id === openId)
  const main = open?.parent ? sessions.find((s) => s.id === open.parent) : open
  const children = main ? sessions.filter((s) => s.parent === main.id) : []
  // The open one is not listed: it is on screen.
  const others = children.filter((s) => s.id !== openId)
  const now = useClock(expanded)
  if (!main || children.length === 0) return null
  const show = (session: SavedSession) => {
    setExpanded(false)
    onOpen(session)
  }
  const row =
    "flex h-7 w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 text-left text-tg-text-2 outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset"
  return (
    <PromptTab
      fold={fold}
      keep={children.some((s) => s.state === "waiting")}
      expanded={expanded}
      onExpandedChange={setExpanded}
      summary={
        <>
          <SubsessionSummary sessions={children} />
          {/* Right of the words, as in the sessions list; also while another one waits or has failed. */}
          {children.some((s) => s.state === "running") && (
            <Spinner className="size-3 shrink-0 text-tg-accent motion-reduce:animate-none" aria-hidden />
          )}
        </>
      }
    >
      <ul aria-label="Other sessions" className="max-h-60 overflow-y-auto border-t p-1">
        {main.id !== openId && (
          <li>
            <button type="button" title={main.title || "New session"} onClick={() => show(main)} className={row}>
              <Undo2Icon className="size-3.5 shrink-0" aria-hidden />
              Main session
            </button>
          </li>
        )}
        {others.map((session) => (
          <li key={session.id}>
            <button type="button" onClick={() => show(session)} className={row}>
              <AgentIcon connectorId={session.connectorId} className="size-3.5 shrink-0" />
              <span className="min-w-0 flex-1 truncate">{session.title || "New session"}</span>
              <span className="shrink-0 font-normal text-muted-foreground tabular-nums">
                {session.state === "running" ? (
                  <Spinner className="size-3 text-tg-accent motion-reduce:animate-none" aria-label="Working" />
                ) : session.state === "waiting" ? (
                  <span className="font-medium text-tg-attention-text">Approve</span>
                ) : session.state === "error" ? (
                  <span className="text-tg-diff-del">Failed</span>
                ) : (
                  timeAgo(session.updatedAt, now)
                )}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </PromptTab>
  )
}
