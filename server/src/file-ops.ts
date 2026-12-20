import { lstat, mkdir, open, realpath, rename, rm } from "node:fs/promises"
import path from "node:path"
import trash from "trash"

/** A refusal with a message for the user. */
export class FileOpError extends Error {}

const exists = (file: string) =>
  lstat(file).then(
    () => true,
    () => false
  )

/** A name for a new file or folder: one path segment. */
function checkName(name: string): string {
  const trimmed = name.trim()
  if (trimmed === "") throw new FileOpError("Give it a name.")
  if (trimmed === "." || trimmed === "..") throw new FileOpError(`"${trimmed}" is not a name.`)
  if (/[\\/\0]/.test(trimmed)) throw new FileOpError("A name cannot contain a slash.")
  if (trimmed.length > 255) throw new FileOpError("The name is too long.")
  return trimmed
}

/** Creates an empty file, or a folder, called `name` in the folder `parent`; returns its path. Never replaces anything. */
export async function createEntry(parent: string, name: string, folder: boolean): Promise<string> {
  const target = path.join(parent, checkName(name))
  try {
    if (folder) await mkdir(target)
    else await (await open(target, "wx")).close()
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "EEXIST") throw new FileOpError("A file or folder with this name exists already.")
    throw error
  }
  return target
}

/** Moves a file or folder into the folder `targetDir` (same name); returns the new path. Never replaces anything. */
export async function moveEntry(source: string, targetDir: string): Promise<string> {
  const target = path.join(targetDir, path.basename(source))
  if (target === source) return target
  const realSource = await realpath(source)
  const realTarget = await realpath(targetDir)
  if (realTarget === realSource || realTarget.startsWith(realSource + path.sep)) {
    throw new FileOpError("A folder cannot be moved into itself.")
  }
  if (await exists(target)) throw new FileOpError("A file or folder with this name is in that folder already.")
  try {
    await rename(source, target)
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "EXDEV") throw new FileOpError("It cannot be moved to another disk.")
    throw error
  }
  return target
}

/** Gives a file or folder a new name in its folder; returns the new path. Never replaces anything. */
export async function renameEntry(source: string, name: string): Promise<string> {
  const target = path.join(path.dirname(source), checkName(name))
  if (target === source) return target
  const [before, taken] = await Promise.all([lstat(source), lstat(target).catch(() => null)])
  // On a disk that ignores case "a.txt" and "A.txt" are one file: changing only the case is fine.
  if (taken && !(taken.ino === before.ino && taken.dev === before.dev)) {
    throw new FileOpError("A file or folder with this name exists already.")
  }
  await rename(source, target)
  return target
}

/** Deletes a file or folder for good (a link is removed, not what it points to). */
export async function removeEntry(file: string): Promise<void> {
  if (!(await exists(file))) throw new FileOpError("It no longer exists.")
  await rm(file, { recursive: true })
}

/** Moves a file or folder to the Trash. The path is taken literally (no globbing). */
export async function trashEntry(file: string): Promise<void> {
  if (!(await exists(file))) throw new FileOpError("It no longer exists.")
  await trash(file, { glob: false })
}
