import path from "node:path"
import { findRepos, gitRepoRoot, warmRepoSummary } from "./git.js"
import type { ProjectStore } from "./project-store.js"
import type { SessionStore, StoredSession } from "./session-store.js"
import { readWorktree, worktreeOf } from "./worktrees.js"

/** Repositories looked up at the same time: few, the user may be opening a session meanwhile. */
const AT_ONCE = 4

/**
 * Asks git for the changes of the repositories of every session that is not archived and of every
 * project, so that each one's counts show at once when it is opened (lastRepoSummary). In the order
 * of the sidebar's "Your turn" (yourTurn in session-sidebar.tsx; nothing works or waits for an
 * answer when the server starts), then `turnDone` is called, then the projects. Stops when `stopped`
 * says so.
 */
export async function warmRepos(
  sessionStore: SessionStore,
  projectStore: ProjectStore,
  stopped: () => boolean,
  { atOnce = AT_ONCE, turnDone }: { atOnce?: number; turnDone?: () => void } = {}
) {
  const [sessions, projects] = await Promise.all([sessionStore.list(), projectStore.list()])
  const rank = (s: StoredSession) => (s.failed ? 0 : s.unread ? 1 : 2)
  const turn = sessions
    .filter((s) => !s.archived)
    .sort((a, b) => rank(a) - rank(b) || b.updatedAt.localeCompare(a.updatedAt))
  const lookUp = async (places: Place[]) => {
    const queue = repositories(places)
    await Promise.all(
      Array.from({ length: atOnce }, async () => {
        for (let next = await queue.next(); !next.done && !stopped(); next = await queue.next()) {
          await warmRepoSummary(next.value, stopped)
        }
      })
    )
  }
  await lookUp(
    turn.map((session) => {
      const linked = projects.find((p) => p.root === session.cwd)?.folders ?? []
      const tree = readWorktree(session.worktree)
      // With the repositories its agent changed files in.
      return { dirs: [session.cwd, ...linked].map((dir) => worktreeOf(tree, dir)), repos: session.repos }
    })
  )
  turnDone?.()
  await lookUp(projects.map((project) => ({ dirs: [project.root, ...project.folders] })))
}

interface Place {
  dirs: string[]
  /** More repositories, as stored. */
  repos?: unknown
}

/** The repositories of the places, in their order, each once; a place is searched when its turn comes. */
async function* repositories(places: Place[]) {
  const searched = new Set<string>()
  const given = new Set<string>()
  for (const { dirs, repos } of places) {
    const found = await Promise.all(dirs.map(async (dir) => (searched.has(dir) ? [] : [dir, ...(await findRepos(dir))])))
    for (const dir of dirs) searched.add(dir)
    const noted = Array.isArray(repos) ? repos.filter((r) => typeof r === "string" && path.isAbsolute(r)) : []
    for (const root of await Promise.all([...found.flat(), ...noted].map(gitRepoRoot))) {
      if (!root || given.has(root)) continue
      given.add(root)
      yield root
    }
  }
}
