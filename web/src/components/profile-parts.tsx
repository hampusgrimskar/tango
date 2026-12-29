import { BanIcon, InfoIcon } from "lucide-react"

import { SettingsPage } from "@/components/settings-parts"
import type { Project } from "@/lib/agent"
import { profileOf, type Profile, type ProfileState } from "@/lib/profiles"
import { cn } from "@/lib/utils"

/** A profile's initial in its colour. Decorative: its name is always beside it or in a tooltip. */
export function ProfileBadge({ profile, className }: { profile: Pick<Profile, "name" | "color">; className?: string }) {
  const color = `var(--tg-profile-${profile.color})`
  return (
    <span
      aria-hidden
      // A tint of the colour (15% in light themes, 25% in dark ones) with the letter in the full colour.
      style={{ backgroundColor: `color-mix(in srgb, ${color} var(--tg-badge-tint), transparent)`, color }}
      className={cn(
        "flex size-4 shrink-0 items-center justify-center rounded-[4px] text-[10px] leading-none font-normal [--tg-badge-tint:15%] dark:[--tg-badge-tint:25%]",
        className
      )}
    >
      {[...profile.name.trim()][0]?.toUpperCase() ?? "?"}
    </span>
  )
}

/** "Profile Work, used by 3 projects." */
export function profileSubtitle(state: ProfileState, projects: Project[], profile: Profile) {
  const roots = new Set([...projects.map((p) => p.root), ...Object.keys(state.projects)])
  const count = [...roots].filter((root) => profileOf(state, root)?.id === profile.id).length
  return `Profile ${profile.name}, used by ${count} ${count === 1 ? "project" : "projects"}.`
}

/** Above the prompt box when no agent may run there, with why (looks like NotificationPrompt). */
export function BlockedNotice({ reason }: { reason: string }) {
  return (
    <div role="status" className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border bg-background/80 px-3 py-1.5 text-sm backdrop-blur-sm">
      <BanIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      <span className="min-w-0 flex-1 wrap-anywhere">{reason}</span>
    </div>
  )
}

/** Above the prompt box: a blocked conversation went on with another agent by itself. */
export function ContinuedNotice({ text }: { text: string }) {
  return (
    <div role="status" className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border bg-background/80 px-3 py-1.5 text-sm backdrop-blur-sm">
      <InfoIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      <span className="min-w-0 flex-1 wrap-anywhere">{text}</span>
    </div>
  )
}

/** In place of a settings page about the profiles while the server cannot read them, with why. */
export function ProfilesError({ title, error }: { title: string; error: string }) {
  return (
    <SettingsPage title={title}>
      <p data-setting role="alert" className="wrap-anywhere text-destructive">
        {error}.
      </p>
      <p className="mt-1.5 text-muted-foreground">No connector is allowed until the file can be read. Fix it, then reload Tango.</p>
    </SettingsPage>
  )
}
