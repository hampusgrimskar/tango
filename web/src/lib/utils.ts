export { cn } from "cn"

/** The last part of a path ("/a/b/" → "b"). */
export function folderName(path: string) {
  return path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || path
}

/** How long ago `iso` was, short: "now", "5 min ago", "2 h ago", "3 d ago", then the date ("12 Nov"). */
export function timeAgo(iso: string, now: number) {
  const minutes = Math.floor((now - Date.parse(iso)) / 60_000)
  if (!(minutes >= 1)) return "now"
  if (minutes < 60) return `${minutes} min ago`
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} h ago`
  if (minutes < 7 * 24 * 60) return `${Math.floor(minutes / (24 * 60))} d ago`
  return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" })
}

/** timeAgo for the sessions list, where the title needs the room: "45m", "2h", "4d". */
export function shortAge(iso: string, now: number) {
  return timeAgo(iso, now).replace(/ (min|h|d) ago$/, (_, unit) => (unit === "min" ? "m" : unit))
}
