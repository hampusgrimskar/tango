import path from "node:path"
import { findRepos, gitRepoRoot, gitRepoSummary, lastRepoSummary } from "./git.js"
import type { ProjectStore } from "./project-store.js"
import type { SessionStore } from "./session-store.js"
import { readWorktree, worktreeOf } from "./worktrees.js"

/** Repositories looked up at the same time: few, the user may be opening a session meanwhile. */
const AT_ONCE = 4

/**
 * Asks git for the changes of the repositories of every project and of every session that is not
 * archived, so that each one's counts show at once when it is opened (lastRepoSummary). The
 * sessions used last come first. Stops when `stopped` says so.
 */
export async function warmRepos(sessionStore: SessionStore, projectStore: ProjectStore, stopped: () => boolean) {
  const [sessions, projects] = await Promise.all([sessionStore.list(), projectStore.list()])
  const dirs = new Set<string>()
  const roots = new Set<string>()
  const recent = sessions.filter((s) => !s.archived).sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))
  for (const session of recent) {
    const tree = readWorktree(session.worktree)
    const linked = projects.find((p) => p.root === session.cwd)?.folders ?? []
    for (const dir of [session.cwd, ...linked]) dirs.add(worktreeOf(tree, dir))
  }
  for (const project of projects) for (const dir of [project.root, ...project.folders]) dirs.add(dir)

  const lookUp = async (root: string | null) => {
    if (!root || roots.has(root) || stopped()) return
    roots.add(root)
    // Known already: a session was opened meanwhile.
    if (!lastRepoSummary(root)) await gitRepoSummary(root)
  }
  await eachOf(dirs, async (dir) => {
    if (stopped()) return
    await lookUp(await gitRepoRoot(dir))
    for (const child of await findRepos(dir)) await lookUp(await gitRepoRoot(child))
  })
  // Those outside its folders that a session's agent changed files in.
  const others = recent.flatMap((s) => (Array.isArray(s.repos) ? s.repos : []))
  await eachOf(new Set(others.filter((r) => typeof r === "string" && path.isAbsolute(r))), lookUp)
}

/** Runs `work` for each item, AT_ONCE at a time. */
async function eachOf<T>(items: Iterable<T>, work: (item: T) => Promise<void>) {
  const queue = items[Symbol.iterator]()
  await Promise.all(
    Array.from({ length: AT_ONCE }, async () => {
      for (let next = queue.next(); !next.done; next = queue.next()) await work(next.value)
    })
  )
}
