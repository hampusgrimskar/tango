import { CheckIcon, FolderIcon, SettingsIcon } from "lucide-react"

import { ProfileBadge } from "@/components/profile-parts"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import type { ConnectorInfo, SavedSession } from "@/lib/agent"
import { blocksText, profileOf, setProjectProfile, useProfiles } from "@/lib/profiles"
import { cn } from "@/lib/utils"

/** A project's profile badge: its name on hover, and a menu to change the profile on click. */
export function ProjectBadge({
  folder,
  label,
  sessions,
  connectors,
  onEdit,
  className,
}: {
  folder: string
  label: string
  /** The project's sessions, to say which ones another profile would block. */
  sessions: SavedSession[]
  connectors: ConnectorInfo[]
  onEdit: (profileId: string) => void
  className?: string
}) {
  const state = useProfiles()
  const current = profileOf(state, folder)
  const warning = (profile: { id: string; connectors: string[] }) => {
    if (profile.id === current?.id) return null
    const blocked = sessions.map((s) => s.connectorId).filter((id) => !profile.connectors.includes(id))
    return blocksText(blocked.length, blocked, connectors)
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`Profile of ${label}: ${current?.name ?? "none"}. Change`}
        title={`Profile: ${current?.name ?? "none"}`}
        onClick={(event) => event.stopPropagation()}
        className={cn(
          "flex size-5 shrink-0 items-center justify-center rounded outline-none hover:bg-sidebar-border/60 focus-visible:ring-2 focus-visible:ring-ring/50 aria-expanded:bg-sidebar-border/60",
          className
        )}
      >
        {current ? <ProfileBadge profile={current} /> : <FolderIcon className="size-3.5 text-muted-foreground" aria-hidden />}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-64">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Profile of this project</DropdownMenuLabel>
          {state.profiles.map((profile) => {
            const blocks = warning(profile)
            return (
              <DropdownMenuItem key={profile.id} className="cursor-pointer gap-2" onClick={() => void setProjectProfile(folder, profile.id)}>
                <ProfileBadge profile={profile} />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate">{profile.name}</span>
                  {/* "!": the highlighted row makes all its text bright. */}
                  {blocks && <span className="text-xs text-tg-diff-del!">{blocks}</span>}
                </span>
                {profile.id === current?.id && <CheckIcon className="size-4 shrink-0" aria-hidden />}
              </DropdownMenuItem>
            )
          })}
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem className="cursor-pointer" onClick={() => onEdit(current?.id ?? state.profiles[0].id)}>
          <SettingsIcon />
          Edit profiles...
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
