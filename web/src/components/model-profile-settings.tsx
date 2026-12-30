import { useRef, useState } from "react"
import { EllipsisIcon, PlusIcon } from "lucide-react"

import { AgentIcon } from "@/components/agent-icon"
import { ModelPicker, useModelLists, type ModelLists } from "@/components/model-picker"
import { NameField } from "@/components/name-field"
import { ProfileDot, ProfilesError } from "@/components/profile-menu"
import { FILLED_FIELD, SettingRow, SettingsGroup, SettingsPage } from "@/components/settings-parts"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Switch } from "@/components/ui/switch"
import type { ConnectorInfo, Project } from "@/lib/agent"
import {
  addProfile,
  blocksText,
  changeProfile,
  removeProfile,
  renameProfile,
  usedBy,
  useProfiles,
  type Profile,
  type ProfileQuestion,
} from "@/lib/profiles"
import { useSettingMatch } from "@/lib/settings-search"
import { cn } from "@/lib/utils"

interface Props extends ModelLists {
  connectors: ConnectorInfo[]
  projects: Project[]
}

/** What is being renamed; `added`: it is new, not renamed from its menu. */
interface Renaming {
  id: string
  added: boolean
}

/** A question before a change that loses something. */
interface Question {
  title: string
  text: string
  /** The sessions it blocks. */
  blocks?: string | null
  action: string
  destructive?: boolean
  run: () => void
}

/** The server's question before a change of this profile. */
function inWords({ sessions, connectors: ids }: ProfileQuestion, profile: Profile, connectors: ConnectorInfo[]) {
  const lost = connectors.filter((c) => ids.includes(c.id)).map((c) => c.name).join(", ")
  return {
    title: `Turn off ${lost}?`,
    text: `Projects with ${profile.name} can no longer use it.`,
    blocks: blocksText(sessions, ids, connectors),
    action: "Turn off",
    destructive: true,
  }
}

/** A tab per profile, with the connectors that its projects can use and its default model. */
export function ModelProfileSettings({
  profileId,
  onPick,
  projects,
  connectors,
  ...lists
}: Props & { profileId: string | undefined; onPick: (id: string) => void }) {
  const state = useProfiles()
  const matches = useSettingMatch()
  const [renaming, setRenaming] = useState<Renaming | null>(null)
  const [question, setQuestion] = useState<Question | null>(null)
  const profile = state.profiles.find((p) => p.id === profileId) ?? state.profiles[0]
  // The search finds the page as a whole: a model says nothing without its profile.
  const words = ["Model profiles", "Connectors", ...connectors.map((c) => c.name), "Default model", "New sessions"].join(" ")
  const shown = profile !== undefined && matches(words)
  const allowed = shown ? connectors.filter((c) => profile.connectors.includes(c.id)) : []
  useModelLists(allowed.map((c) => c.id), lists)
  if (state.error) return <ProfilesError title="Model profiles" error={state.error} />
  if (!shown) return null

  /** Makes a change; asks first when the server wants to know (it blocks sessions, for example). */
  const make = async (send: (confirmed?: boolean) => Promise<ProfileQuestion | null>) => {
    const asked = await send()
    if (asked) setQuestion({ ...inWords(asked, profile, connectors), run: () => void send(true) })
  }
  const askDeleteProfile = () =>
    setQuestion({
      title: "Delete profile?",
      text: `Deletes ${profile.name}. Tasks stay.`,
      action: "Delete",
      destructive: true,
      run: () => void removeProfile(profile.id),
    })
  const renamingOf = (id: string) => ({
    renaming: renaming?.id === id ? renaming : null,
    onRename: () => setRenaming({ id, added: false }),
    onRenamed: () => setRenaming(null),
  })

  return (
    <SettingsPage title="Model profiles" info={`Every project has a model profile: ${state.profiles[0].name}, until you choose another one. It sets the connectors and the default model of the project. Its models for tasks are in Subsession rules.`}>
      <div data-setting role="group" aria-label="Profile" className="flex max-w-full flex-wrap items-center gap-0.5">
        {state.profiles.map((p) => (
          <ProfileTab
            key={p.id}
            profile={p}
            selected={p === profile}
            {...renamingOf(p.id)}
            onSelect={() => onPick(p.id)}
            onDelete={askDeleteProfile}
            kept={
              p === state.profiles[0] ? "Projects without a chosen profile use it" : usedBy(state, projects, p.id)
            }
          />
        ))}
        <Button
          variant="ghost"
          size="sm"
          className="font-normal text-muted-foreground"
          onClick={() => {
            const id = addProfile()
            onPick(id)
            setRenaming({ id, added: true })
          }}
        >
          <PlusIcon />
          New profile
        </Button>
      </div>
      <p className="mt-1.5 mb-3 truncate text-muted-foreground">
        {usedBy(state, projects, profile.id) ?? "Not used by any project"}
      </p>
      <SettingsGroup title="Connectors">
        {connectors.map((c) => {
          const on = profile.connectors.includes(c.id)
          const last = on && profile.connectors.length === 1
          return (
            <SettingRow
              key={c.id}
              name={c.name}
              icon={<AgentIcon connectorId={c.id} className="size-4 shrink-0" />}
              info={last ? "At least one connector stays on." : undefined}
              keywords={words}
            >
              <Switch
                aria-label={c.name}
                checked={on}
                disabled={last}
                onCheckedChange={(next) => void make((confirmed) => changeProfile(profile.id, { connectors: { [c.id]: next } }, confirmed))}
              />
            </SettingRow>
          )
        })}
      </SettingsGroup>
      <SettingsGroup>
        <SettingRow name="Default model" info="For new sessions, and for tasks without a model of their own." keywords={words}>
          <div className="w-52 min-w-0">
            <ModelPicker
              models={lists.models}
              listRefresh={lists.listRefresh}
              efforts={lists.efforts}
              onRequestEfforts={lists.onRequestEfforts}
              connectors={allowed}
              label={`new sessions in ${profile.name}`}
              value={profile.standard}
              onChange={(next) => next && void changeProfile(profile.id, { standard: next })}
              className={FILLED_FIELD}
            />
          </div>
        </SettingRow>
      </SettingsGroup>
      <Ask question={question} onClose={() => setQuestion(null)} />
    </SettingsPage>
  )
}

function Ask({ question, onClose }: { question: Question | null; onClose: () => void }) {
  // Keeps its words while it fades out.
  const [shown, setShown] = useState(question)
  if (question && question !== shown) setShown(question)
  return (
    <Dialog open={question !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{shown?.title}</DialogTitle>
          <DialogDescription>
            {shown?.text}
            {shown?.blocks && <span className="mt-1 block text-tg-diff-del">{shown.blocks}</span>}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant={shown?.destructive ? "destructive" : "default"}
            onClick={() => {
              shown?.run()
              onClose()
            }}
          >
            {shown?.action}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

interface RenameProps {
  renaming: Renaming | null
  onRename: () => void
  onRenamed: () => void
}

/** A profile's tab (looks like the connector tabs of the Models page); the selected one has a menu. */
function ProfileTab({
  profile,
  selected,
  renaming,
  onRename,
  onRenamed,
  onSelect,
  onDelete,
  kept,
}: RenameProps & {
  profile: Profile
  selected: boolean
  onSelect: () => void
  onDelete: () => void
  /** Why it cannot be deleted. */
  kept: string | null
}) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <div className={cn("flex items-center rounded-md", selected ? "bg-muted font-medium" : "text-muted-foreground hover:text-foreground")}>
      {renaming ? (
        <label className="flex items-center gap-1.5 py-1 pl-2.5">
          <ProfileDot color={profile.color} />
          <NameField
            input={input}
            label="Profile name"
            name={profile.name}
            added={renaming.added}
            check={(name) => (name.trim() ? null : "A profile needs a name")}
            onSave={(name) => {
              if (name) void renameProfile(profile.id, name)
              onRenamed()
            }}
            onCancel={() => {
              if (renaming.added) void removeProfile(profile.id)
              onRenamed()
            }}
            className="field-sizing-content max-w-40 min-w-8 bg-transparent"
          />
        </label>
      ) : (
        <button
          type="button"
          aria-pressed={selected}
          onClick={onSelect}
          className={cn(
            "flex items-center gap-1.5 rounded-md py-1 pl-2.5 outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
            selected ? "pr-1" : "pr-2.5"
          )}
        >
          <ProfileDot color={profile.color} />
          <span className="max-w-40 truncate">{profile.name}</span>
        </button>
      )}
      {selected && (
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button variant="ghost" size="icon-xs" className="mr-1 text-muted-foreground" aria-label={`More for ${profile.name}`} title="Rename, delete" />
            }
          >
            <EllipsisIcon />
          </DropdownMenuTrigger>
          <DropdownMenuContent className="w-fit max-w-60" finalFocus={() => input.current ?? true}>
            <DropdownMenuItem onClick={onRename}>Rename</DropdownMenuItem>
            <DropdownMenuItem disabled={kept !== null} onClick={onDelete}>
              <span className="min-w-0">
                Delete
                {kept && <span className="block truncate text-xs text-muted-foreground">{kept}</span>}
              </span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  )
}
