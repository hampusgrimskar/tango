import type { SavedSession } from "@/lib/agent"

/** The subsessions of each session, by its id; one whose parent is gone is a session of its own. */
export function subsessionsOf(sessions: SavedSession[]) {
  const ids = new Set(sessions.map((s) => s.id))
  const children = new Map<string, SavedSession[]>()
  for (const s of sessions) {
    if (s.parent != null && ids.has(s.parent)) children.set(s.parent, [...(children.get(s.parent) ?? []), s])
  }
  return children
}

/** What useNotifications remembers between two lists of sessions, by sessionKey. */
export interface NewsMemory {
  states: Map<string, SavedSession["state"]>
  /** Their turn ended while a subsession worked: told when none works any more. */
  held: Set<string>
}

export const sessionKey = (s: SavedSession) => `${s.connectorId}/${s.id}`

/**
 * What a new list of sessions has to tell the user: a session waits for an answer or its reply
 * failed (at once), or its reply is done (once none of its subsessions works, and the session has
 * not started another turn). A subsession's end is no news: its parent's reply to the report is.
 */
export function sessionNews(before: NewsMemory, sessions: SavedSession[]) {
  const children = subsessionsOf(sessions)
  const memory: NewsMemory = { states: new Map(), held: new Set() }
  const news: { session: SavedSession; message: string }[] = []
  for (const session of sessions) {
    const key = sessionKey(session)
    const was = before.states.get(key)
    memory.states.set(key, session.state)
    if (session.state === "waiting") {
      if (was !== "waiting") news.push({ session, message: "Waiting for your answer" })
    } else if (session.parent) {
      continue
    } else if (session.state === "error") {
      if (was === "running") news.push({ session, message: "The reply failed" })
    } else if (!session.state && (was === "running" || before.held.has(key))) {
      const working = children.get(session.id)?.some((s) => s.state === "running" || s.state === "waiting")
      if (working) memory.held.add(key)
      else news.push({ session, message: "The reply is done" })
    }
  }
  return { news, memory }
}
