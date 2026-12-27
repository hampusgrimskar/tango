import { CheckIcon, XIcon } from "lucide-react"

import { AgentIcon } from "@/components/agent-icon"
import { Spinner } from "@/components/ui/spinner"
import type { SavedSession } from "@/lib/agent"

/** The connectors of `sessions`, each once, ordered by when it last started one (the latest last). */
function connectorsByStart(sessions: SavedSession[]) {
  const oldestFirst = [...sessions].sort((a, b) => (a.started ?? "").localeCompare(b.started ?? ""))
  // A set keeps the place of an id's first insert, so go from the latest and turn the result around.
  return [...new Set(oldestFirst.reverse().map((s) => s.connectorId))].reverse()
}

/** The agents' logos on round grounds (white, black in the dark themes), each overlapping half of the one before: the agent of
 * the latest started subsession is on the right, on top. */
function Logos({ sessions }: { sessions: SavedSession[] }) {
  return (
    <span className="flex shrink-0 items-center -space-x-[9px]" aria-hidden>
      {connectorsByStart(sessions).map((id) => (
        <span key={id} className="relative flex size-[18px] items-center justify-center rounded-full bg-white ring-1 ring-black/10 dark:bg-black dark:ring-white/20">
          <AgentIcon connectorId={id} className="size-3" />
        </span>
      ))}
    </span>
  )
}

/** The state of `sessions` in words: "1 of 2 working". */
function useWords(sessions: SavedSession[]) {
  const inState = (state: SavedSession["state"]) => sessions.filter((s) => s.state === state).length
  const [working, waiting, failed] = [inState("running"), inState("waiting"), inState("error")]
  // "3 working" when all are, else "1 of 3 working". The icons say what is counted.
  const summary = (n: number, what: string) =>
    n === sessions.length ? `${n} ${what}` : `${n} of ${sessions.length} ${what}`
  const state = waiting > 0 ? "waiting" : working > 0 ? "working" : failed > 0 ? "failed" : "done"
  const text =
    state === "waiting" ? summary(waiting, state) : state === "working" ? summary(working, state) : state === "failed" ? summary(failed, state) : `${sessions.length} done`
  return { state, text } as const
}

/** The logos of the agents of `sessions` and one mark for what they do (the tab on the prompt box). */
export function SubsessionIcons({ sessions }: { sessions: SavedSession[] }) {
  const { state, text } = useWords(sessions)
  return (
    <>
      <Logos sessions={sessions} />
      <span className="flex size-3.5 shrink-0 items-center justify-center" title={`Subsessions: ${text}`}>
        {state === "waiting" ? (
          <span className="size-2 rounded-full bg-tg-attention" />
        ) : state === "working" ? (
          <Spinner className="size-3 text-tg-accent motion-reduce:animate-none" aria-hidden />
        ) : state === "failed" ? (
          <XIcon className="size-3.5 text-tg-diff-del" aria-hidden />
        ) : (
          <CheckIcon className="size-3.5" aria-hidden />
        )}
        <span className="sr-only">Subsessions: {text}</span>
      </span>
    </>
  )
}

/** The logos of the agents of `sessions` and what they do: "1 of 2 working". */
export function SubsessionSummary({ sessions }: { sessions: SavedSession[] }) {
  const { state, text } = useWords(sessions)
  return (
    <>
      <Logos sessions={sessions} />
      <span className="min-w-0 truncate">
        <span className={state === "waiting" ? "font-medium text-tg-attention-text" : state === "failed" ? "text-tg-diff-del" : undefined}>
          {text}
        </span>
        <span className="sr-only">, subsessions</span>
      </span>
    </>
  )
}
