import { CircleDotIcon, Loader2Icon } from "lucide-react"

import { cn } from "@/lib/utils"

/**
 * "Running": a spinning arc, or a still dot when the user asks for less motion. Hidden from
 * screen readers; the state is said in words next to it.
 */
export function RunningIcon({ className }: { className?: string }) {
  return (
    <>
      <Loader2Icon aria-hidden className={cn("size-3.5 shrink-0 animate-spin motion-reduce:hidden", className)} />
      <CircleDotIcon aria-hidden className={cn("hidden size-3.5 shrink-0 motion-reduce:block", className)} />
    </>
  )
}
