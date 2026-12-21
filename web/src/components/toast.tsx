import { useEffect, type ReactNode } from "react"
import { createPortal } from "react-dom"

import { cn } from "@/lib/utils"

/** A short message with an optional Undo. */
export interface ToastInfo {
  /** A new one replaces the one on screen and restarts the time. */
  id: number
  text: string
  icon?: ReactNode
  undo?: () => void
}

/** How long it stays, in ms. */
const SHOWN_FOR = 6000

/**
 * The toast at the bottom of the sessions list (`inline`), or at the bottom of the window while
 * the list is closed.
 */
export function Toast({ toast, onDismiss, inline = false }: { toast: ToastInfo | null; onDismiss: () => void; inline?: boolean }) {
  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(onDismiss, SHOWN_FOR)
    return () => clearTimeout(timer)
    // The time restarts for a new toast, not when the parent renders again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [toast?.id])
  if (!toast) return null
  const box = (
    <div
      role="status"
      className={cn(
        "chat-enter flex min-w-0 items-center gap-2 rounded-lg border bg-popover px-3 py-2 text-sm text-popover-foreground shadow-md",
        inline ? "mr-4 shrink-0 islands:mr-0" : "fixed bottom-44 left-1/2 z-50 max-w-[90vw] -translate-x-1/2"
      )}
    >
      {toast.icon && <span className="flex shrink-0 text-muted-foreground [&_svg]:size-4">{toast.icon}</span>}
      <span className="min-w-0 flex-1 truncate" title={toast.text}>{toast.text}</span>
      {toast.undo && (
        <button
          type="button"
          onClick={() => {
            toast.undo?.()
            onDismiss()
          }}
          className="shrink-0 rounded font-medium text-tg-accent-text outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          Undo
        </button>
      )}
    </div>
  )
  return inline ? box : createPortal(box, document.body)
}
