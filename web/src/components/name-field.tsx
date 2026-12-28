import { useRef, useState, type RefObject } from "react"

import { cn } from "@/lib/utils"

/** The name of a profile while it is typed. Enter keeps it; Esc keeps the old one, and drops a new one. */
export function NameField({
  input,
  label,
  name,
  added,
  onSave,
  onCancel,
  check,
  className,
}: {
  input: RefObject<HTMLInputElement | null>
  label: string
  name: string
  added: boolean
  /** null: without a good name it keeps the one it has. */
  onSave: (name: string | null) => void
  onCancel: () => void
  /** Why it cannot have a name. */
  check: (name: string) => string | null
  className?: string
}) {
  const [error, setError] = useState<string | null>(null)
  // Enter and Esc take the field away, and that blurs it.
  const done = useRef(false)
  const save = (value: string) => {
    if (done.current) return
    done.current = true
    onSave(check(value) ? null : value.trim())
  }
  return (
    <>
      <input
        ref={input}
        // From the menu, the menu moves the focus here once it has closed.
        autoFocus={added}
        defaultValue={name}
        aria-label={label}
        aria-invalid={error !== null}
        maxLength={40}
        onFocus={(event) => event.target.select()}
        onChange={(event) => setError(check(event.target.value))}
        onBlur={(event) => save(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            // It would press the button that gets the focus next.
            event.preventDefault()
            if (!check(event.currentTarget.value)) save(event.currentTarget.value)
          }
          if (event.key !== "Escape") return
          // Keeps the dialog open.
          event.stopPropagation()
          done.current = true
          onCancel()
        }}
        className={cn("outline-none", className)}
      />
      {error && (
        <span role="alert" className="block truncate text-xs text-destructive">
          {error}
        </span>
      )}
    </>
  )
}
