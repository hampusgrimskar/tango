import { ChevronRightIcon } from "lucide-react"

import { AgentIcon } from "@/components/agent-icon"
import { Markdown } from "@/components/markdown"
import type { ChatEntry } from "@/lib/agent"

const ENDED = { done: "finished", stopped: "was stopped", failed: "failed", closed: "was closed" }

/** How a subsession ended, where its report reached this session; its reply folds open. */
export function SubsessionReportCard({ report }: { report: Extract<ChatEntry, { role: "report" }> }) {
  return (
    <details className="group/report rounded-lg border text-sm">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 outline-none focus-visible:ring-2 focus-visible:ring-ring/50 [&::-webkit-details-marker]:hidden">
        <AgentIcon connectorId={report.connectorId} className="size-3.5 shrink-0" />
        <span className="min-w-0 truncate" title={report.title}>
          {report.title}
        </span>
        <span className="shrink-0 text-muted-foreground">
          {ENDED[report.status]}
          {report.userJoined && ", you wrote in it"}
        </span>
        <ChevronRightIcon
          className="ml-auto size-4 shrink-0 text-muted-foreground transition-transform group-open/report:rotate-90"
          aria-hidden
        />
      </summary>
      <div className="border-t px-3 py-2">
        {report.text.trim() ? <Markdown text={report.text} /> : <p className="text-muted-foreground">No reply.</p>}
      </div>
    </details>
  )
}
