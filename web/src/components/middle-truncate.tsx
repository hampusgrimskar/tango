import { cn } from "@/lib/utils"

/** This many characters at the end stay when there is no room for the whole text. */
const TAIL = 14

/** Text on one line that is cut in the middle when it is too long: long names often differ at the end. */
export function MiddleTruncate({ text, className }: { text: string; className?: string }) {
  // Short: cut at the end, if ever.
  const at = text.length > 2 * TAIL ? text.length - TAIL : text.length
  return (
    <span className={cn("flex min-w-0", className)}>
      <span className="sr-only">{text}</span>
      <span aria-hidden className="min-w-0 truncate whitespace-pre">
        {text.slice(0, at)}
      </span>
      {at < text.length && (
        <span aria-hidden className="shrink-0 whitespace-pre">
          {text.slice(at)}
        </span>
      )}
    </span>
  )
}
