import { AgentIcon } from "@/components/agent-icon"
import type { SavedSession } from "@/lib/agent"

/** The connectors of `sessions`, each once, ordered by when it last started one (the latest last). */
function connectorsByStart(sessions: SavedSession[]) {
  const oldestFirst = [...sessions].sort((a, b) => (a.started ?? "").localeCompare(b.started ?? ""))
  // A set keeps the place of an id's first insert, so go from the latest and turn the result around.
  return [...new Set(oldestFirst.reverse().map((s) => s.connectorId))].reverse()
}

/** The logos of the agents of `sessions` and what they do: "1 of 2 working". */
export function SubsessionSummary({ sessions }: { sessions: SavedSession[] }) {
  const inState = (state: SavedSession["state"]) => sessions.filter((s) => s.state === state).length
  const [working, waiting, failed] = [inState("running"), inState("waiting"), inState("error")]
  // "3 working" when all are, else "1 of 3 working". The icons say what is counted.
  const summary = (n: number, what: string) =>
    n === sessions.length ? `${n} ${what}` : `${n} of ${sessions.length} ${what}`
  return (
    <>
      {/* The agents' logos on round white grounds, each overlapping half of the one before: the agent
          of the latest started subsession is on the right, on top. */}
      <span className="flex shrink-0 items-center -space-x-[9px]" aria-hidden>
        {connectorsByStart(sessions).map((id) => (
          <span key={id} className="relative flex size-[18px] items-center justify-center rounded-full bg-white ring-1 ring-black/10">
            <AgentIcon connectorId={id} className="size-3" />
          </span>
        ))}
      </span>
      <span className="min-w-0 truncate">
        {waiting > 0 ? (
          <span className="font-medium text-tg-attention-text">{summary(waiting, "waiting")}</span>
        ) : working > 0 ? (
          summary(working, "working")
        ) : failed > 0 ? (
          <span className="text-tg-diff-del">{summary(failed, "failed")}</span>
        ) : (
          `${sessions.length} done`
        )}
        <span className="sr-only">, subsessions</span>
      </span>
    </>
  )
}
