import { useEffect, useRef, type ComponentProps } from "react"
import { CheckIcon, MinusIcon } from "lucide-react"

import { MARK } from "@/components/git-layout"
import { cn } from "@/lib/utils"

/**
 * The Git view's checkbox (user): 14 px with a thin grey border and a grey mark, no fill. It is 24 px to
 * click without taking that room in the layout. `bare`: a label around it is the click target.
 */
export function GitCheckbox({
  partial = false,
  bare = false,
  title,
  ...props
}: ComponentProps<"input"> & { partial?: boolean; bare?: boolean }) {
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = partial
  })
  const Target = bare ? "span" : "label"
  const icon = "pointer-events-none absolute size-3 text-muted-foreground opacity-0"
  return (
    <Target title={title} className={cn("relative z-10 flex shrink-0 cursor-pointer items-center justify-center", bare ? MARK : "-m-[5px] size-6")}>
      <input
        ref={ref}
        type="checkbox"
        className={cn(
          "peer cursor-pointer appearance-none rounded-[3px] border border-muted-foreground/70 outline-none hover:border-muted-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background",
          MARK
        )}
        {...props}
      />
      <CheckIcon aria-hidden strokeWidth={3} className={cn(icon, "peer-[:checked:not(:indeterminate)]:opacity-100")} />
      <MinusIcon aria-hidden strokeWidth={3} className={cn(icon, "peer-indeterminate:opacity-100")} />
    </Target>
  )
}
