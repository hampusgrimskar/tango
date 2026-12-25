export { cn } from "cn"

/** The last part of a path ("/a/b/" → "b"). */
export function folderName(path: string) {
  return path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || path
}
