import { BanIcon, ChevronDownIcon } from "lucide-react"

import { SettingsPage } from "@/components/settings-parts"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import type { ConnectorInfo, SavedSession } from "@/lib/agent"
import { blocksText, profileOf, setProjectProfile, useProfiles, type Profile } from "@/lib/profiles"

/** A profile's colour. Decorative: its name is always beside it. */
export function ProfileDot({ color }: { color: Profile["color"] }) {
  return (
    <span
      aria-hidden
      style={{ backgroundColor: `var(--tg-profile-${color})` }}
      className="size-2 shrink-0 self-center rounded-full"
    />
  )
}

interface ProfileMenuProps {
  /** The project's name and root folder. */
  project: string
  root: string
  /** The project's sessions, to say which ones another profile would block. */
  sessions: SavedSession[]
  connectors: ConnectorInfo[]
  onEdit: () => void
}

/** The profile of the project on screen, in the top row; a click opens a menu to change it. */
export function ProfileMenu({ project, root, sessions, connectors, onEdit }: ProfileMenuProps) {
  const state = useProfiles()
  const current = profileOf(state, root)
  /** "Blocks 2 sessions using Kiro CLI"; null when the profile allows all the project's sessions. */
  const warning = (profile: Profile) => {
    if (profile.id === current?.id) return null
    const blocked = sessions.map((s) => s.connectorId).filter((id) => !profile.connectors.includes(id))
    return blocksText(blocked.length, blocked, connectors)
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`Profile for ${project}: ${current?.name ?? "none"}. Change`}
        title={`Profile for ${project}`}
        render={
          <Button
            variant="ghost"
            size="sm"
            className="font-normal text-tg-text-2 hover:bg-tg-nav-hover aria-expanded:bg-tg-row-active"
          />
        }
      >
        {current && <ProfileDot color={current.color} />}
        <span className="max-w-20 truncate">{current?.name ?? "No profile"}</span>
        <ChevronDownIcon className="text-muted-foreground" aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-80">
        <DropdownMenuGroup>
          <DropdownMenuLabel className="truncate" title={project}>
            Profile for {project}
          </DropdownMenuLabel>
          <DropdownMenuRadioGroup value={current?.id ?? ""} onValueChange={(id: string) => void setProjectProfile(root, id)}>
            {state.profiles.map((profile) => {
              const blocks = warning(profile)
              return (
                <DropdownMenuRadioItem key={profile.id} value={profile.id} closeOnClick className="cursor-pointer gap-2">
                  <ProfileDot color={profile.color} />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate">{profile.name}</span>
                    {/* "!": the highlighted row makes all its text bright. */}
                    {blocks && <span className="text-xs text-tg-diff-del!">{blocks}</span>}
                  </span>
                </DropdownMenuRadioItem>
              )
            })}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem className="cursor-pointer" onClick={onEdit}>
          Edit profiles in Settings
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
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
