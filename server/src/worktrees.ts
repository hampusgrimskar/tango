import { execFile } from "node:child_process"
import { randomBytes } from "node:crypto"
import { mkdir, readdir, readFile, realpath, rmdir, stat, unlink, writeFile } from "node:fs/promises"
import path from "node:path"

/**
 * Git worktrees of a session (BACKLOG.md, Decisions: "Worktrees per session"). A session started
 * with "New worktree" on works in a worktree of each repository of its project instead of the
 * repository itself, all on one branch of its own, so several sessions can change the same repos
 * at once. They live in <projects folder>/_worktrees/<project>/<id>/<repo name>.
 */

/** The folder of the worktrees, in the projects folder (a blank project cannot take its name). */
export const WORKTREES_DIR = "_worktrees"
/**
 * In a session's worktree folder, next to the worktrees: the process id of the server that made
 * them, so another server's startup cleanup leaves them alone while it runs.
 */
const OWNER_FILE = ".tango-owner"
/** A checkout of a large repository takes a while. */
const GIT_TIMEOUT_MS = 120_000

/** One repository's worktree. */
export interface WorktreeRepo {
  /** The folder of the project it stands in for (the project root or a linked folder). */
  repo: string
  /** The worktree's folder. */
  path: string
  /** The commit it started from. */
  base: string
}

/** The worktrees of one session. */
export interface Worktree {
  id: string
  /** The branch of all of them. */
  branch: string
  /** The folder they are in. */
  dir: string
  repos: WorktreeRepo[]
}

export class WorktreeError extends Error {}

function git(cwd: string, args: string[]) {
  return new Promise<string>((resolve, reject) => {
    execFile("git", ["-C", cwd, ...args], { timeout: GIT_TIMEOUT_MS }, (error, stdout, stderr) => {
      if (error) reject(new WorktreeError((stderr || error.message).trim()))
      else resolve(stdout.trim())
    })
  })
}

const exists = (dir: string) => stat(dir).then(() => true, () => false)

/** Whether `folder` is the top of a git repository (not a folder inside one). */
async function isRepoRoot(folder: string) {
  try {
    const top = await git(folder, ["rev-parse", "--show-toplevel"])
    return (await realpath(top)) === (await realpath(folder))
  } catch {
    return false
  }
}

/** The folders of `folders` that are a repository's top folder, in order. */
export async function repoRoots(folders: string[]) {
  const roots = await Promise.all(folders.map(isRepoRoot))
  return folders.filter((_, i) => roots[i])
}

/** The worktree folder of `folder`, or `folder` itself when it has none. */
export const worktreeOf = (tree: Worktree | undefined, folder: string) =>
  tree?.repos.find((r) => r.repo === folder)?.path ?? folder

/** Reads a Worktree stored with a session (sessions.json may have been edited by hand). */
export function readWorktree(value: unknown): Worktree | undefined {
  const t = value as Worktree | null | undefined
  const ok =
    typeof t?.id === "string" &&
    typeof t.branch === "string" &&
    typeof t.dir === "string" &&
    Array.isArray(t.repos) &&
    t.repos.every((r) => typeof r?.repo === "string" && typeof r.path === "string" && typeof r.base === "string")
  return ok ? t : undefined
}

/**
 * Makes a worktree of each repository among `folders` in `<parent>/_worktrees/<project>/<id>`, on
 * a new branch `tango/<id>` from the commit each one is on. Undoes what it made when one fails.
 */
export async function createWorktrees(parent: string, project: string, folders: string[]): Promise<Worktree> {
  const repos = await repoRoots(folders)
  if (repos.length === 0) throw new WorktreeError("This project has no git repository to make a worktree of")
  let id = randomBytes(3).toString("hex")
  let dir = path.join(parent, WORKTREES_DIR, project, id)
  while (await exists(dir)) {
    id = randomBytes(3).toString("hex")
    dir = path.join(parent, WORKTREES_DIR, project, id)
  }
  const tree: Worktree = { id, branch: `tango/${id}`, dir, repos: [] }
  await mkdir(dir, { recursive: true })
  await writeFile(path.join(dir, OWNER_FILE), `${process.pid}\n`)
  const names = new Set<string>()
  /** The repository whose worktree is being added: git may have made its branch before it failed. */
  let adding: string | null = null
  try {
    for (const repo of repos) {
      const base = path.basename(repo) || "repo"
      let name = base
      for (let n = 2; names.has(name); n++) name = `${base}-${n}`
      names.add(name)
      const head = await git(repo, ["rev-parse", "--verify", "HEAD"]).catch(() => {
        throw new WorktreeError(`${base} has no commit to start a worktree from`)
      })
      const target = path.join(dir, name)
      adding = repo
      await git(repo, ["worktree", "add", "-b", tree.branch, target, head])
      adding = null
      tree.repos.push({ repo, path: target, base: head })
    }
  } catch (error) {
    if (adding) {
      await git(adding, ["worktree", "prune"]).catch(() => {})
      await git(adding, ["branch", "-d", tree.branch]).catch(() => {})
    }
    await removeWorktrees(tree).catch(() => {})
    throw error
  }
  return tree
}

/**
 * What keeps the worktrees from being removed safely: uncommitted changes (untracked files too),
 * and commits on the checked-out branch that no other branch (local or remote) has. Empty: none.
 */
export async function checkWorktrees(tree: Worktree) {
  const problems: string[] = []
  for (const { path: dir, base } of tree.repos) {
    if (!(await exists(dir))) continue
    const name = path.basename(dir)
    try {
      if (await git(dir, ["status", "--porcelain"])) problems.push(`uncommitted changes in ${name}`)
      const head = await git(dir, ["rev-parse", "HEAD"])
      if (head === base) continue
      const branch = await git(dir, ["symbolic-ref", "--quiet", "HEAD"]).catch(() => "")
      const elsewhere = (await git(dir, ["for-each-ref", "--contains", head, "--format=%(refname)", "refs/heads", "refs/remotes"]))
        .split("\n")
        .filter((ref) => ref && ref !== branch)
      if (elsewhere.length === 0) {
        const count = Number(await git(dir, ["rev-list", "--count", `${base}..${head}`]).catch(() => "0"))
        if (count > 0) problems.push(`${count} unmerged commit${count === 1 ? "" : "s"} in ${name}`)
        else problems.push(`unmerged commits in ${name}`)
      }
    } catch (error) {
      problems.push(`${name}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return problems
}

/**
 * Removes the worktrees (never by force: git refuses one with changes) and their branch where git
 * deletes it without force (merged). Returns the repositories whose branch was kept.
 */
export async function removeWorktrees(tree: Worktree) {
  const keptBranches: string[] = []
  for (const { repo, path: dir } of tree.repos) {
    if (await exists(dir)) await git(repo, ["worktree", "remove", dir])
    else await git(repo, ["worktree", "prune"]).catch(() => {})
    try {
      await git(repo, ["branch", "-d", tree.branch])
    } catch {
      if (await git(repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${tree.branch}`]).then(() => true, () => false)) {
        keptBranches.push(path.basename(repo))
      }
    }
  }
  await unlink(path.join(tree.dir, OWNER_FILE)).catch(() => {})
  await rmdir(tree.dir).catch(() => {})
  // The project's folder of worktrees goes with its last one.
  await rmdir(path.dirname(tree.dir)).catch(() => {})
  return keptBranches
}

/**
 * Makes the worktrees of a session again where they are gone (removed when it was archived): from
 * its branch where that is still there, else a new branch of that name from the repository's
 * current commit (the branch was merged and deleted). Returns the worktrees with the commit each
 * one starts from now.
 */
export async function restoreWorktrees(tree: Worktree): Promise<Worktree> {
  await mkdir(tree.dir, { recursive: true })
  await writeFile(path.join(tree.dir, OWNER_FILE), `${process.pid}\n`)
  const repos: WorktreeRepo[] = []
  for (const entry of tree.repos) {
    if (await exists(entry.path)) {
      repos.push(entry)
      continue
    }
    const { repo, path: target } = entry
    await git(repo, ["worktree", "prune"]).catch(() => {})
    const branch = await git(repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${tree.branch}`]).catch(() => null)
    if (branch) {
      await git(repo, ["worktree", "add", target, tree.branch])
      repos.push(entry)
    } else {
      const head = await git(repo, ["rev-parse", "--verify", "HEAD"])
      await git(repo, ["worktree", "add", "-b", tree.branch, target, head])
      repos.push({ ...entry, base: head })
    }
  }
  return { ...tree, repos }
}

/** Whether a process with this id runs (one of another user counts too). */
function running(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM"
  }
}

/**
 * Removes the worktrees in `<parent>/_worktrees` that no stored session uses (`used`: their ids)
 * and whose server no longer runs: left by a crash, or a server that stopped before it removed
 * them. Only what git knows as a worktree goes, never by force (one with changes stays), and its
 * branch only if merged. Returns the folders it removed.
 */
export async function removeOrphanWorktrees(parent: string, used: Set<string>) {
  const removed: string[] = []
  const root = path.join(parent, WORKTREES_DIR)
  for (const project of await readdir(root).catch(() => [] as string[])) {
    const projectDir = path.join(root, project)
    for (const id of await readdir(projectDir).catch(() => [] as string[])) {
      const dir = path.join(projectDir, id)
      if (used.has(id)) continue
      const owner = Number((await readFile(path.join(dir, OWNER_FILE), "utf8").catch(() => "")).trim())
      if (owner && owner !== process.pid && running(owner)) continue
      for (const name of await readdir(dir).catch(() => [] as string[])) {
        if (name === OWNER_FILE) continue
        const worktree = path.join(dir, name)
        // The repository it belongs to: git's common folder is <repo>/.git.
        const common = await git(worktree, ["rev-parse", "--path-format=absolute", "--git-common-dir"]).catch(() => null)
        const top = await git(worktree, ["rev-parse", "--show-toplevel"]).catch(() => null)
        if (!common || !top || (await realpath(top).catch(() => top)) !== (await realpath(worktree).catch(() => worktree))) continue
        const repo = path.dirname(common)
        try {
          await git(repo, ["worktree", "remove", worktree])
          removed.push(worktree)
        } catch (error) {
          console.error(`Kept the worktree ${worktree}:`, error instanceof Error ? error.message : error)
          continue
        }
        await git(repo, ["branch", "-d", `tango/${id}`]).catch(() => {})
      }
      if ((await readdir(dir).catch(() => [])).every((name) => name === OWNER_FILE)) {
        await unlink(path.join(dir, OWNER_FILE)).catch(() => {})
        await rmdir(dir).catch(() => {})
      }
    }
    await rmdir(projectDir).catch(() => {})
  }
  return removed
}
