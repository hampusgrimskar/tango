import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
import path from "node:path"
import { DATA_DIR } from "./data-dir.js"
import { allRepoSummaries, onRepoSummary, restoreRepoSummaries, type RepoSummary } from "./git.js"

/** Where the last known changes of each repository are kept. */
export const DEFAULT_REPOS_FILE = path.join(DATA_DIR, "repos.json")

const SAVE_DELAY_MS = 1000

function isSummary(value: unknown): value is RepoSummary {
  const s = value as RepoSummary | null
  return (
    typeof s?.root === "string" &&
    typeof s.name === "string" &&
    typeof s.files === "number" &&
    typeof s.added === "number" &&
    typeof s.removed === "number" &&
    Array.isArray(s.changes)
  )
}

/**
 * Keeps the last known changes of the repositories in `file` (lastRepoSummary), so that the first
 * session after a start shows them while git looks again. Returns what stops it, after a last save.
 */
export async function keepRepoSummaries(file: string): Promise<() => Promise<void>> {
  const stored = await readFile(file, "utf8")
    .then((text) => (JSON.parse(text) as { repos?: unknown }).repos)
    .catch(() => null) // missing or unreadable: none yet
  if (Array.isArray(stored)) restoreRepoSummaries(stored.filter(isSummary))
  let timer: NodeJS.Timeout | undefined
  let writing = Promise.resolve()
  const save = () => {
    clearTimeout(timer)
    timer = undefined
    writing = writing
      .then(async () => {
        await mkdir(path.dirname(file), { recursive: true })
        // One name: quitting during a save leaves it behind, and the next save takes it over.
        const temp = `${file}.tmp`
        await writeFile(temp, JSON.stringify({ repos: allRepoSummaries() }) + "\n", { mode: 0o600 })
        await rename(temp, file)
      })
      .catch((error) => console.error(`Could not save ${file}:`, error))
    return writing
  }
  const off = onRepoSummary(() => {
    timer ??= setTimeout(() => void save(), SAVE_DELAY_MS)
  })
  return async () => {
    off()
    await (timer ? save() : writing)
  }
}
