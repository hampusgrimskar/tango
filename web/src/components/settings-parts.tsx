import type { ReactNode } from "react"
import { Popover } from "@base-ui/react/popover"
import { InfoIcon } from "lucide-react"

import { Input } from "@/components/ui/input"
import { useSearching, useSettingMatch } from "@/lib/settings-search"
import { cn } from "@/lib/utils"

/** A text field or picker on a settings page has no outline. */
export const FILLED_FIELD = "border-transparent bg-muted dark:bg-muted"

/** An i that explains a setting on hover, click or tap. For what the name does not say. */
export function Info({ about, children }: { about: string; children: ReactNode }) {
  return (
    <Popover.Root>
      <Popover.Trigger
        openOnHover
        delay={150}
        aria-label={`About ${about}`}
        className="flex size-5 shrink-0 items-center justify-center rounded-full text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 data-popup-open:text-foreground"
      >
        <InfoIcon className="size-3.5" aria-hidden />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner className="isolate z-50" side="top" sideOffset={4} collisionPadding={8}>
          <Popover.Popup
            initialFocus={false}
            className="max-h-60 w-fit max-w-72 overflow-y-auto rounded-md bg-foreground px-2.5 py-1.5 text-xs text-background outline-none"
          >
            {children}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  )
}

/** While the search is in use, a part without a matching setting is hidden. */
const HIDE_EMPTY = "hidden has-data-setting:block"

/** A page, or a page's part of the search results: its title and settings. */
export function SettingsPage({ title, info, subtitle, children }: { title: string; info?: string; subtitle?: string; children: ReactNode }) {
  const searching = useSearching()
  return (
    <section aria-label={title} className={cn(searching && HIDE_EMPTY)}>
      {/* Stays at the top, so the settings do not scroll under the dialog's close button. */}
      <div className="sticky top-0 z-10 mb-2 flex h-7 items-center gap-1 bg-popover pr-8">
        <h2 className="text-base font-medium">{title}</h2>
        {info && <Info about={title}>{info}</Info>}
      </div>
      {subtitle && <p className="mb-3 text-muted-foreground">{subtitle}</p>}
      {children}
    </section>
  )
}

/** A list of settings, one per line with a line between, with an optional heading. */
export function SettingsGroup({ title, info, children }: { title?: string; info?: string; children: ReactNode }) {
  const searching = useSearching()
  return (
    <div className={cn("not-last:mb-5", searching && HIDE_EMPTY)}>
      {title && (
        <div className="mb-1.5 flex h-5 items-center gap-1 text-xs text-muted-foreground">
          <h3>{title}</h3>
          {info && <Info about={title}>{info}</Info>}
        </div>
      )}
      <div className="divide-y">{children}</div>
    </div>
  )
}

/** One setting: its name and explanation on the left, its control on the right. */
export function SettingRow({
  name,
  icon,
  info,
  keywords = "",
  note,
  children,
}: {
  name: string
  /** Before the name. */
  icon?: ReactNode
  info?: string
  /** More words the search finds it by. */
  keywords?: string
  /** A state the user has to see, below the name, such as an error. */
  note?: ReactNode
  children?: ReactNode
}) {
  const matches = useSettingMatch()
  if (!matches(`${name} ${keywords}`, info)) return null
  return (
    <div data-setting className="flex min-h-11 items-center gap-3 py-1.5">
      {icon}
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1">
          <span className="truncate" title={name}>
            {name}
          </span>
          {info && <Info about={name}>{info}</Info>}
        </div>
        {note}
      </div>
      {children}
    </div>
  )
}

/** The filter above a long list, with the list's button beside it. The search takes its place. */
export function ListBar({
  value,
  onChange,
  placeholder,
  children,
}: {
  value: string
  onChange: (value: string) => void
  placeholder: string
  children: ReactNode
}) {
  if (useSearching()) return null
  return (
    <div className="mb-3 flex items-center gap-2">
      <Input value={value} onChange={(event) => onChange(event.target.value)} placeholder={placeholder} aria-label={placeholder} className={FILLED_FIELD} />
      {children}
    </div>
  )
}
