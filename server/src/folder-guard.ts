import { realpath, stat } from "node:fs/promises"
import path from "node:path"

/**
 * Which projects a folder concerns, however it is written: the innermost one around it, and those
 * with folders inside it. A folder is known by its device and
 * inode, so a symlink, another letter case or a second mount of it is the same one.
 */

/** A folder and the folders it is in, by identity, itself first. */
export type Chain = string[]

async function chainOf(folder: string): Promise<Chain> {
  // Of a folder that is gone, the rest of the path below what is still there counts as written.
  const gone: string[] = []
  let dir = path.resolve(folder)
  for (;;) {
    try {
      dir = await realpath(dir)
      break
    } catch (error) {
      // One that may not be looked at is not "gone": nothing is known of it, so nothing is allowed.
      if (!["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error
      gone.push(path.basename(dir).toLowerCase())
      dir = path.dirname(dir)
    }
  }
  const chain: Chain = []
  for (let at = dir; ; at = path.dirname(at)) {
    const { dev, ino } = await stat(at, { bigint: true })
    chain.push(`${dev}:${ino}`)
    if (path.dirname(at) === at) break
  }
  let id = chain[0]
  for (const name of gone.reverse()) chain.unshift((id = `${id}/${name}`))
  return chain
}

/** The chains of folders for one check: each is looked at once. */
export function folderChains() {
  const chains = new Map<string, Promise<Chain>>()
  return (folder: string) => {
    let known = chains.get(folder)
    if (!known) chains.set(folder, (known = chainOf(folder)))
    return known
  }
}

/** A folder of a project: its root folder, one linked to it, or that of a session's worktrees. */
export interface ProjectFolder {
  /** The project's root folder. */
  project: string
  folder: string
  kind: "root" | "linked" | "worktrees"
}

/** Another project that has to allow what works in a folder. */
export interface FolderOwner {
  project: string
  /** The project's folder is around this one or is the same; else it is inside. */
  around: boolean
}

/**
 * The other projects that `folder` of the project in `root` concerns, given all `folders`.
 * A folder belongs to the innermost project around it: from the folder outward, the first root folder or
 * worktrees folder ends the search. A linked folder does not end it: it may be a part of another
 * project, which counts too.
 * `folder` contains the folders of other projects: each of those counts.
 */
export async function ownersOf(
  folder: string,
  root: string,
  folders: ProjectFolder[],
  chain: (folder: string) => Promise<Chain>
): Promise<FolderOwner[]> {
  const own = await chain(folder)
  const at = new Map<string, ProjectFolder[]>()
  const owners: FolderOwner[] = []
  for (const f of folders) {
    const theirs = await chain(f.folder)
    at.set(theirs[0], [...(at.get(theirs[0]) ?? []), f])
    if (f.project !== root && theirs.indexOf(own[0]) > 0) owners.push({ project: f.project, around: false })
  }
  for (const id of own) {
    const here = at.get(id) ?? []
    for (const f of here) if (f.project !== root) owners.push({ project: f.project, around: true })
    if (here.some((f) => f.kind !== "linked")) break
  }
  return owners
}
