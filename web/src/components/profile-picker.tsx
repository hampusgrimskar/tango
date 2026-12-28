import { useState } from "react"
import { CheckIcon, ChevronDownIcon, PencilIcon, PlusIcon, Trash2Icon } from "lucide-react"

import { ProfileBadge } from "@/components/profile-parts"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import type { Project } from "@/lib/agent"
import { addProfile, removeProfile, renameProfile, usedBy, useProfiles, type Profile } from "@/lib/profiles"

/** What is being renamed; `added`: it is new, so cancelling deletes it. */
interface Renaming {
  id: string
  name: string
  added: boolean
}

/**
 * Selects the profile that the pages of the Agents group edit. Its menu also makes a new profile and
 * renames or deletes the selected one.
 */
export function ProfilePicker({
  selected,
  projects,
  onPick,
}: {
  selected: Profile | undefined
  projects: Project[]
  onPick: (id: string) => void
}) {
  const state = useProfiles()
  const [renaming, setRenaming] = useState<Renaming | null>(null)
  const [deleting, setDeleting] = useState<Profile | null>(null)
  if (state.profiles.length === 0 || !selected) return null
  /** Why the selected profile cannot be deleted. */
  const kept = selected === state.profiles[0] ? "Projects without a chosen profile use it" : usedBy(state, projects, selected.id)
  const finishRename = () => {
    const name = renaming?.name.trim()
    if (renaming && name) void renameProfile(renaming.id, name)
    setRenaming(null)
  }
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          aria-label={`Profile: ${selected.name}. Change`}
          className="flex w-full items-center gap-2 rounded-md bg-muted px-2 py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50 aria-expanded:bg-muted/70"
        >
          <ProfileBadge profile={selected} />
          <span className="min-w-0 flex-1 truncate">{selected.name}</span>
          <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-56">
          <DropdownMenuGroup>
            <DropdownMenuLabel>Profile</DropdownMenuLabel>
            {state.profiles.map((profile) => (
              <DropdownMenuItem key={profile.id} className="cursor-pointer gap-2" onClick={() => onPick(profile.id)}>
                <ProfileBadge profile={profile} />
                <span className="min-w-0 flex-1 truncate">{profile.name}</span>
                {profile.id === selected.id && <CheckIcon className="size-4 shrink-0" aria-hidden />}
              </DropdownMenuItem>
            ))}
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            className="cursor-pointer"
            onClick={() => {
              const id = addProfile()
              onPick(id)
              setRenaming({ id, name: "New profile", added: true })
            }}
          >
            <PlusIcon />
            New profile
          </DropdownMenuItem>
          <DropdownMenuItem className="cursor-pointer" onClick={() => setRenaming({ id: selected.id, name: selected.name, added: false })}>
            <PencilIcon />
            Rename
          </DropdownMenuItem>
          <DropdownMenuItem disabled={kept !== null} className="cursor-pointer" onClick={() => setDeleting(selected)}>
            <Trash2Icon />
            <span className="min-w-0">
              Delete
              {kept && <span className="block truncate text-xs text-muted-foreground">{kept}</span>}
            </span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Dialog
        open={renaming !== null}
        onOpenChange={(open) => {
          if (open) return
          if (renaming?.added) void removeProfile(renaming.id)
          setRenaming(null)
        }}
      >
        <DialogContent className="sm:max-w-sm">
          <form
            className="flex flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault()
              finishRename()
            }}
          >
            <DialogHeader>
              <DialogTitle>{renaming?.added ? "New profile" : "Rename profile"}</DialogTitle>
            </DialogHeader>
            <Input
              autoFocus
              aria-label="Profile name"
              value={renaming?.name ?? ""}
              maxLength={60}
              onChange={(event) => renaming && setRenaming({ ...renaming, name: event.target.value })}
              onFocus={(event) => event.currentTarget.select()}
            />
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  if (renaming?.added) void removeProfile(renaming.id)
                  setRenaming(null)
                }}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={!renaming?.name.trim()}>
                Save
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <Dialog open={deleting !== null} onOpenChange={(open) => !open && setDeleting(null)}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Delete profile?</DialogTitle>
            <DialogDescription>Deletes {deleting?.name} with its tasks, stars and permissions.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleting(null)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                if (deleting) {
                  void removeProfile(deleting.id)
                  onPick(state.profiles[0].id)
                }
                setDeleting(null)
              }}
            >
              Delete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
