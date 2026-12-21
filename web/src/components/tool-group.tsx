import { Fragment, memo, useContext, useEffect, useState, type ReactNode } from "react"
import { BrainIcon, CheckIcon, ChevronRightIcon, XIcon } from "lucide-react"

import { FolderContext } from "@/components/image-thumb"
import { RunningIcon } from "@/components/running-icon"
import { ThoughtEntry } from "@/components/thought-entry"
import { ToolCallEntry, ToolText } from "@/components/tool-call-entry"
import { useNow } from "@/lib/use-now"
import {
  buildRows,
  callDuration,
  callFailed,
  callLabel,
  callRunning,
  countCalls,
  formatDuration,
  groupDuration,
  kindLabel,
  SLOW_STEP_MS,
  STUCK_STEP_MS,
  type GroupEntry,
  type ToolEntry,
} from "@/lib/tool-groups"
import { cn } from "@/lib/utils"

/** How many of the latest steps show under the summary line while the group runs. */
const LIVE_STEPS = 3
/**
 * How long "Thinking…" stays after the agent stops thinking. A quick tool call stops it for about
 * 50 ms (measured with Kiro CLI); without the wait the last row would flash on every step.
 */
const THINKING_HOLD_MS = 400

interface ToolGroupProps {
  /** A run of tool calls with the thoughts next to them (lib/tool-groups.ts). */
  entries: GroupEntry[]
  /** The run is still going: the reply runs and nothing but tool calls and thoughts came after it. */
  live: boolean
  /** The agent waits for the user (an approval) right after this run. */
  waiting?: boolean
  /**
   * The agent is thinking after the last step, with no thought text to show: the text of that row
   * ("Thinking…"), shown as the last step of the list.
   */
  idle?: string
  /** Entries that arrive while the group is on screen rise and fade in (.chat-enter), as other
   * messages do; not while a history is replayed. */
  animate?: boolean
  onAnswerPermission: (id: string, optionId: string | null) => void
}

/** "Run tests" as "run tests", but not "SQL" or "README.md" (a capital followed by a capital). */
const lowerFirst = (text: string) => (/^[A-Z][a-z]/.test(text) ? text.charAt(0).toLowerCase() + text.slice(1) : text)

/** A step's text: the agent's description of a command, else what the tool works on. */
function StepText({ entry }: { entry: ToolEntry }) {
  const { call } = entry
  return call.description !== null && call.command !== null ? (
    <span className="min-w-0 truncate">{call.description}</span>
  ) : (
    <ToolText call={call} />
  )
}

/**
 * A run of tool calls and the thoughts next to them, under one summary line that stays where it is
 * in every state: "Working · 1m 24s · 5 edits" while it runs, "Worked for 2m 10s · 5 edits" once
 * it is done. While it runs, the latest three steps show below the line; opening the line shows
 * all steps.
 */
export const ToolGroup = memo(
  ToolGroupView,
  (a, b) =>
    a.live === b.live &&
    a.waiting === b.waiting &&
    a.idle === b.idle &&
    a.animate === b.animate &&
    a.onAnswerPermission === b.onAnswerPermission &&
    a.entries.length === b.entries.length &&
    a.entries.every((entry, i) => entry === b.entries[i])
)

function ToolGroupView({ entries, live, waiting = false, idle, animate = false, onAnswerPermission }: ToolGroupProps) {
  const toolEntries = entries.filter((e): e is ToolEntry => e.role === "tool")
  const calls = toolEntries.map((e) => e.call)
  const thoughts = entries.filter((e) => e.role === "thought")
  const failed = calls.filter(callFailed).length
  const current = toolEntries.findLast((e) => callRunning(e.call))
  // Still running when the reply is over: the agent was stopped, or failed.
  const stopped = !live && current !== undefined
  const state = live ? (waiting ? "waiting" : "working") : stopped ? "stopped" : "done"

  // The clock ticks while the group runs; a finished one keeps the time its last step ended at.
  const now = useNow(live)
  const total = groupDuration(entries, live, now)
  const stuckFor = live && !waiting && current?.started != null ? now - current.started : 0
  const slow = stuckFor >= STUCK_STEP_MS && current ? `${lowerFirst(callLabel(current.call))} for ${formatDuration(stuckFor)}` : null

  // null: the user has not opened or folded it.
  const [chosen, setChosen] = useState<boolean | null>(null)
  const open = chosen ?? false
  // The steps stay in the page while they fold (the height animates to 0), then leave it.
  const [rendered, setRendered] = useState(open)
  if (open && !rendered) setRendered(true)
  const [showThinking, setShowThinking] = useState(false)
  // The entries the group had when it appeared (it fades in as a whole); later ones fade in alone.
  const [initial] = useState(entries.length)

  const counts = countCalls(calls)
  const head =
    state === "working"
      ? "Working"
      : state === "waiting"
        ? "Waiting for you"
        : state === "stopped"
          ? total === null
            ? "Stopped"
            : `Stopped after ${formatDuration(total)}`
          : total === null
            ? "Worked"
            : `Worked for ${formatDuration(total)}`
  const rest: ReactNode[] = []
  if (live && total !== null) rest.push(formatDuration(total))
  if (slow) rest.push(slow)
  if (counts) rest.push(counts)
  if (failed > 0) rest.push(<span className="text-tg-diff-del">{failed} failed</span>)

  // Said once when the state changes, not every second (the time is not in a live region).
  const announcement =
    state === "working" ? "" : state === "waiting" ? "Waiting for you" : state === "stopped" ? "Stopped" : failed > 0 ? `Finished, ${failed} failed` : "Finished"

  // The steps under the summary while it runs: the latest few, the newest one the current step.
  const lastEntry = entries.at(-1)
  const thinking = live && !waiting && lastEntry?.role === "thought" ? lastEntry : null
  // The agent thinks after the last step: from the time that step ended.
  const idleSince = idle ? (toolEntries.at(-1)?.ended ?? null) : null
  // The agent thinks now (a thought, or "Thinking…" without text), or stopped less than
  // THINKING_HOLD_MS ago: the last row stays "Thinking…".
  const thinkingNow = Boolean(thinking || idle)
  const [held, setHeld] = useState(thinkingNow)
  if (thinkingNow && !held) setHeld(true)
  useEffect(() => {
    if (thinkingNow) return
    const timer = setTimeout(() => setHeld(false), THINKING_HOLD_MS)
    return () => clearTimeout(timer)
  }, [thinkingNow])
  const thinkingRow = live && !waiting && (thinkingNow || held)
  // The last time the agent thought without text (the idle row): from when it began to when it ended.
  const [idleRun, setIdleRun] = useState<{ since: number | null; until: number | null } | null>(null)
  if (idle && !thinking && (idleRun === null || idleRun.until !== null)) setIdleRun({ since: idleSince, until: null })
  // It ends when the next tool call or thought starts (else at the clock's last tick).
  const idleEnd = Math.max(toolEntries.at(-1)?.started ?? -Infinity, entries.findLast((e) => e.role === "thought")?.started ?? -Infinity)
  if (!idle && idleRun !== null && idleRun.until === null)
    setIdleRun({ ...idleRun, until: idleRun.since !== null && idleEnd > idleRun.since ? idleEnd : now })
  // Once the agent stops thinking, its last thinking (a thought, or the idle row) stays as
  // "Thought for 4s" until the next one replaces it, so the list does not jump between three and
  // four lines.
  const thought = entries.findLast((e) => e.role === "thought")
  const thoughtTook = thought?.started != null && thought.updated !== null ? thought.updated - thought.started : null
  const idleTook = idleRun?.since != null && idleRun.until !== null ? idleRun.until - idleRun.since : null
  const idleLater = idleRun?.until != null && (thought === undefined || idleRun.until > (thought.updated ?? -Infinity))
  const lastThought =
    thinkingRow || (thought === undefined && idleRun === null) ? null : { took: idleLater ? idleTook : thoughtTook }
  // The last LIVE_STEPS tool calls, then the thinking row as an extra line after them.
  const steps = [
    ...toolEntries.slice(-LIVE_STEPS).map((entry) => ({ key: entry.call.id, entry, done: false })),
    ...(thinkingRow ? [{ key: "thinking", entry: null, done: false }] : []),
    ...(lastThought ? [{ key: "thinking", entry: null, done: true }] : []),
  ]

  return (
    <div
      role="group"
      aria-label={calls.length === 1 ? "1 tool call" : `${calls.length} tool calls`}
      className="flex min-w-0 flex-col"
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setChosen(!open)}
        className="flex w-full min-w-0 items-center gap-1.5 rounded text-left text-tg-text-2 tabular-nums outline-none select-none hover:text-tg-text focus-visible:ring-2 focus-visible:ring-ring/50"
      >
        {state === "working" ? (
          <RunningIcon className="text-tg-accent" />
        ) : state === "waiting" ? (
          <span className="flex size-3.5 shrink-0 items-center justify-center" aria-hidden>
            <span className="size-2 rounded-full bg-tg-attention" />
          </span>
        ) : state === "stopped" ? (
          <XIcon className="size-3.5 shrink-0 text-tg-diff-del" aria-hidden />
        ) : (
          <CheckIcon className="size-3.5 shrink-0 text-tg-text-faint" aria-hidden />
        )}
        <span className="min-w-0 truncate">
          <span className={cn(live && "font-medium text-tg-text")}>{head}</span>
          {rest.map((part, i) => (
            <Fragment key={i}>
              {" · "}
              {part}
            </Fragment>
          ))}
        </span>
        <ChevronRightIcon
          className={cn("size-3.5 shrink-0 transition-transform motion-reduce:transition-none", open && "rotate-90")}
          aria-hidden
        />
      </button>
      <span role="status" aria-live="polite" className="sr-only">
        {announcement}
      </span>

      {/* Done: a thin rule under the summary, across the column. The run is a break between messages. */}
      {!live && <span aria-hidden className="mt-1.5 h-px bg-border" />}

      {/* While it runs: the latest steps. They go when it ends; the summary line does not move. */}
      {live && !open && steps.length > 0 && (
        <div className="mt-2 ml-1.5 flex flex-col gap-1.5 border-l border-tg-line-subtle pl-3">
          {steps.map(({ key, entry, done }) => {
            if (!entry) {
              if (done) return <ThoughtRow key={key} took={lastThought?.took ?? null} />
              // The agent thinks: a brain and "Thinking…" (no time: it starts again at every step,
              // the summary line has the total).
              return <ThinkingRow key={key} label={idle && !thinking ? idle : "Thinking…"} since={null} now={now} />
            }
            const isCurrent = callRunning(entry.call)
            const isFailed = callFailed(entry.call)
            const took = callDuration(entry)
            const duration = isCurrent ? (entry.started === null ? null : now - entry.started) : took
            return (
              <div key={key} className={cn("flex min-w-0 items-center gap-1.5", isCurrent ? "text-tg-text" : "text-tg-text-muted")}>
                {isCurrent ? (
                  <RunningIcon className="text-tg-accent" />
                ) : isFailed ? (
                  <XIcon className="size-3.5 shrink-0 text-tg-diff-del" aria-hidden />
                ) : (
                  <CheckIcon className="size-3.5 shrink-0 text-tg-text-muted" aria-hidden />
                )}
                <span className="w-14 shrink-0 text-tg-text-faint">{kindLabel(entry.call)}</span>
                <StepText entry={entry} />
                {duration !== null && duration >= (isCurrent ? 1000 : SLOW_STEP_MS) && (
                  <span className="shrink-0 text-xs text-tg-text-faint tabular-nums">· {formatDuration(duration)}</span>
                )}
              </div>
            )
          })}
        </div>
      )}

      {/* Opened: every step, thoughts behind one toggle, edits of one file in one row. */}
      {(open || rendered) && (
        <div
          inert={!open}
          onTransitionEnd={(event) => {
            if (event.target === event.currentTarget && !open) setRendered(false)
          }}
          className={cn(
            "grid transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none",
            open ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"
          )}
        >
          <div className="min-h-0 overflow-hidden">
            <div className="mt-2 ml-1.5 flex flex-col gap-1.5 border-l border-tg-line-subtle pl-3">
              {buildRows(entries).map((row) => {
                const first = row.type === "call" ? row.entry : row.entries[0]
                return (
                  <div key={first.call.id} className={cn(animate && entries.indexOf(first) >= initial && "chat-enter")}>
                    {row.type === "call" ? (
                      <ToolCallEntry
                        call={row.entry.call}
                        permission={row.entry.permission}
                        onAnswer={onAnswerPermission}
                        duration={callDuration(row.entry)}
                      />
                    ) : (
                      <EditsRow path={row.path} entries={row.entries} onAnswerPermission={onAnswerPermission} />
                    )}
                  </div>
                )
              })}
              {idle && live && !thinking && <ThinkingRow label={idle} since={idleSince} now={now} />}
              {thoughts.length > 0 && (
                <div className="flex flex-col gap-1.5">
                  <button
                    type="button"
                    aria-expanded={showThinking}
                    onClick={() => setShowThinking((value) => !value)}
                    className="flex w-fit items-center gap-1.5 rounded text-xs text-tg-text-faint outline-none hover:text-tg-text focus-visible:ring-2 focus-visible:ring-ring/50"
                  >
                    <BrainIcon className="size-3.5 shrink-0" aria-hidden />
                    {showThinking ? "Hide" : "Show"} thinking ({thoughts.length})
                  </button>
                  {showThinking &&
                    entries.map(
                      (entry, i) =>
                        entry.role === "thought" && (
                          <ThoughtEntry key={i} text={entry.text} started={entry.started} updated={entry.updated} active={false} />
                        )
                    )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

/** The agent is thinking: a brain, "Thinking…" and, after a second, how long it has gone on. */
function ThinkingRow({ label, since, now }: { label: string; since: number | null; now: number }) {
  const duration = since === null ? null : now - since
  return (
    <div className="flex min-w-0 items-center gap-1.5 text-tg-text">
      <BrainIcon className="size-3.5 shrink-0 text-tg-accent" aria-hidden />
      <span className="shimmer min-w-0 truncate text-muted-foreground motion-reduce:shimmer-none">{label}</span>
      {duration !== null && duration >= 1000 && (
        <span className="shrink-0 text-xs text-tg-text-faint tabular-nums">· {formatDuration(duration)}</span>
      )}
    </div>
  )
}

/** The agent's last thinking, once it is over: a brain and "Thought for 4s" ("Thought" when the time is not known). */
function ThoughtRow({ took }: { took: number | null }) {
  return (
    <div className="flex min-w-0 items-center gap-1.5 text-tg-text-muted">
      <BrainIcon className="size-3.5 shrink-0" aria-hidden />
      <span className="min-w-0 truncate">{took !== null && took >= 1000 ? `Thought for ${formatDuration(took)}` : "Thought"}</span>
    </div>
  )
}

/** Consecutive edits of one file as one row: "Edit  server/src/a.ts · 5 changes"; opening it shows each edit. */
function EditsRow({
  path,
  entries,
  onAnswerPermission,
}: {
  path: string
  entries: ToolEntry[]
  onAnswerPermission: (id: string, optionId: string | null) => void
}) {
  const [open, setOpen] = useState(false)
  const folder = useContext(FolderContext)
  const shown = folder ? path.replaceAll(folder.replace(/\/$/, "") + "/", "") : path
  // The sum of the edits' times, when every one of them is known.
  const durations = entries.map(callDuration)
  const took = durations.every((d) => d !== null) ? durations.reduce<number>((sum, d) => sum + (d ?? 0), 0) : null
  const failed = entries.some((e) => callFailed(e.call))
  return (
    <div className="flex flex-col gap-1.5">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="flex min-w-0 items-center gap-1.5 rounded text-left text-tg-text-2 outline-none hover:text-tg-text focus-visible:ring-2 focus-visible:ring-ring/50"
      >
        <span className="w-14 shrink-0 text-tg-text-faint">Edit</span>
        <span className="min-w-0 truncate font-mono text-[13px]">{shown}</span>
        <span className="shrink-0 text-xs text-tg-text-faint">· {entries.length} changes</span>
        {took !== null && took >= SLOW_STEP_MS && (
          <span className="shrink-0 text-xs text-tg-text-faint tabular-nums">· {formatDuration(took)}</span>
        )}
        <ChevronRightIcon
          className={cn("size-3.5 shrink-0 transition-transform motion-reduce:transition-none", open && "rotate-90")}
          aria-hidden
        />
        {failed && <XIcon className="size-3.5 shrink-0 text-tg-diff-del" aria-label="An edit failed" />}
      </button>
      {open && (
        <div className="ml-14 flex flex-col gap-1.5 border-l border-tg-line-subtle pl-3">
          {entries.map((entry) => (
            <ToolCallEntry
              key={entry.call.id}
              call={entry.call}
              permission={entry.permission}
              onAnswer={onAnswerPermission}
              duration={callDuration(entry)}
            />
          ))}
        </div>
      )}
    </div>
  )
}
