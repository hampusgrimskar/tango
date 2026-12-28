import { useState } from "react"
import { ChevronRightIcon, DownloadIcon, PlusIcon } from "lucide-react"

import { ModelPicker, useModelLists, type ModelLists } from "@/components/model-picker"
import { ProfileBadge, ProfilesError } from "@/components/profile-parts"
import { SettingRow, SettingsGroup, SettingsPage } from "@/components/settings-parts"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import type { ConnectorInfo } from "@/lib/agent"
import {
  addProfileTask,
  changeProfileTask,
  importTasks,
  modelOf,
  removeProfileTask,
  setSubsessions,
  useProfiles,
  type ModelPick,
  type Profile,
  type Task,
} from "@/lib/profiles"
import { useSearching } from "@/lib/settings-search"
import { cn } from "@/lib/utils"

const ENABLE = "Subsessions"
const ABOUT = "Let agents start subsessions for these tasks. A subsession is a session of any agent that works next to theirs; its last reply comes back when it is done."

type Props = ModelLists & { connectors: ConnectorInfo[]; profile: Profile | undefined; subtitle: string | undefined }

/** The selected profile's switch for subsessions and its tasks, each with a model. */
export function SubsessionRules({ connectors, profile, subtitle, ...lists }: Props) {
  const { error } = useProfiles()
  const searching = useSearching()
  /** The expanded task; `added`: it is new, so its name gets the focus. */
  const [open, setOpen] = useState<{ id: string; added: boolean } | null>(null)
  const [importing, setImporting] = useState(false)
  const shown = profile?.subsessions && !searching ? connectors.filter((c) => profile.connectors.includes(c.id)) : []
  useModelLists(shown.map((c) => c.id), lists)
  if (error) return <ProfilesError title="Orchestration" error={error} />
  if (!profile) return null
  const toggle = <Switch aria-label={ENABLE} checked={profile.subsessions} onCheckedChange={(on) => void setSubsessions(profile.id, on)} />
  if (searching) {
    const words = ["Orchestration", "Tasks", "Subsession rules", ...profile.tasks.map((t) => t.name)].join(" ")
    return (
      <SettingsPage title="Orchestration">
        <SettingsGroup>
          <SettingRow name={ENABLE} info={ABOUT} keywords={words}>
            {toggle}
          </SettingRow>
        </SettingsGroup>
      </SettingsPage>
    )
  }
  const allowed = connectors.filter((c) => profile.connectors.includes(c.id))
  return (
    <SettingsPage title="Orchestration" subtitle={subtitle}>
      <SettingsGroup>
        <SettingRow name={ENABLE} info={ABOUT}>
          {toggle}
        </SettingRow>
      </SettingsGroup>
      {profile.subsessions && (
        <>
          <ProfileTasks
            profile={profile}
            allowed={allowed}
            lists={lists}
            open={open}
            onOpen={setOpen}
            onImport={() => setImporting(true)}
          />
          <ImportTasks
            profile={profile}
            connectors={connectors}
            lists={lists}
            open={importing}
            onClose={() => setImporting(false)}
          />
        </>
      )}
    </SettingsPage>
  )
}

function ProfileTasks({
  profile,
  allowed,
  lists,
  open,
  onOpen,
  onImport,
}: {
  profile: Profile
  allowed: ConnectorInfo[]
  lists: ModelLists
  open: { id: string; added: boolean } | null
  onOpen: (next: { id: string; added: boolean } | null) => void
  onImport: () => void
}) {
  const { profiles } = useProfiles()
  const others = profiles.some((p) => p.id !== profile.id && p.tasks.length > 0)
  return (
    <section aria-label="Tasks">
      <div className="flex h-9 items-center gap-1 text-xs text-muted-foreground">
        <h3 className="flex-1">Tasks</h3>
        <Button
          variant="ghost"
          size="sm"
          className="font-normal text-muted-foreground"
          disabled={!others}
          title={others ? undefined : "No other profile has tasks"}
          onClick={onImport}
        >
          <DownloadIcon />
          Import
        </Button>
        <Button variant="secondary" size="sm" className="font-normal" onClick={() => onOpen({ id: addProfileTask(profile.id), added: true })}>
          <PlusIcon />
          New task
        </Button>
      </div>
      {profile.tasks.length === 0 ? (
        <p className="py-1 text-muted-foreground">No tasks yet. The agent decides when to use a subsession.</p>
      ) : (
        <div className="divide-y border-t">
          {profile.tasks.map((task) => (
            <TaskRow
              key={task.id}
              profile={profile}
              task={task}
              allowed={allowed}
              lists={lists}
              open={open?.id === task.id}
              added={open?.id === task.id && open.added}
              onToggle={() => onOpen(open?.id === task.id ? null : { id: task.id, added: false })}
            />
          ))}
        </div>
      )}
    </section>
  )
}

/** A task's row with its name and model, and below it its instructions when it is open. */
function TaskRow({
  profile,
  task,
  allowed,
  lists,
  open,
  added,
  onToggle,
}: {
  profile: Profile
  task: Task
  allowed: ConnectorInfo[]
  lists: ModelLists
  open: boolean
  added: boolean
  onToggle: () => void
}) {
  const name = task.name.trim() || "Unnamed task"
  return (
    <div className="py-1.5">
      <div className="flex min-h-9 items-center gap-2">
        <button
          type="button"
          aria-expanded={open}
          aria-label={name}
          title={open ? undefined : name}
          onClick={onToggle}
          className={cn(
            "flex h-8 min-w-0 items-center gap-1.5 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
            !open && "flex-1"
          )}
        >
          <ChevronRightIcon
            aria-hidden
            className={cn("size-4 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none", open && "rotate-90")}
          />
          {!open && <span className={cn("truncate", !task.name.trim() && "text-muted-foreground")}>{name}</span>}
        </button>
        {open && (
          <Input
            autoFocus={added}
            value={task.name}
            onChange={(event) => void changeProfileTask(profile.id, task.id, { name: event.target.value })}
            placeholder="Task name"
            aria-label="Task name"
            maxLength={200}
            className="h-7 min-w-0 flex-1 border-transparent bg-muted px-1.5 dark:bg-muted"
          />
        )}
        <div className="w-60 shrink-0">
          <ModelPicker
            models={lists.models}
            listRefresh={lists.listRefresh}
            efforts={lists.efforts}
            onRequestEfforts={lists.onRequestEfforts}
            connectors={allowed}
            label={`${name} in ${profile.name}`}
            value={task.pick}
            fallback={profile.standard}
            onChange={(next) => void changeProfileTask(profile.id, task.id, { pick: next })}
          />
        </div>
      </div>
      {open && (
        <div className="flex items-start gap-2 pt-1.5 pl-5.5">
          <Textarea
            value={task.instructions ?? ""}
            onChange={(event) => void changeProfileTask(profile.id, task.id, { instructions: event.target.value })}
            placeholder="Instructions for the agent (optional)"
            aria-label="Instructions"
            maxLength={4000}
            className="min-h-9 border-transparent bg-muted dark:bg-muted"
          />
          <Button variant="ghost" className="shrink-0 text-muted-foreground" onClick={() => void removeProfileTask(profile.id, task.id)}>
            Remove
          </Button>
        </div>
      )}
    </div>
  )
}

/** "Claude Opus 4.5 · High": a model with its effort, by name when the lists have it. */
function pickText(pick: ModelPick, lists: ModelLists, connectors: ConnectorInfo[]) {
  const model = pick.model
    ? (lists.models[pick.connectorId]?.choices.find((c) => c.id === pick.model)?.name ?? pick.model)
    : `Chosen by ${connectors.find((c) => c.id === pick.connectorId)?.name ?? pick.connectorId}`
  const effort = pick.effort
    ? (lists.efforts[`${pick.connectorId}\n${pick.model}`]?.find((e) => e.id === pick.effort)?.name ??
      pick.effort.charAt(0).toUpperCase() + pick.effort.slice(1))
    : null
  return effort ? `${model} · ${effort}` : model
}

/** Copies tasks of the other profiles into the profile. */
function ImportTasks({
  profile,
  connectors,
  lists,
  open,
  onClose,
}: {
  profile: Profile
  connectors: ConnectorInfo[]
  lists: ModelLists
  open: boolean
  onClose: () => void
}) {
  const { profiles } = useProfiles()
  /** Keys "profileId\ntaskId" of the ticked tasks. */
  const [ticked, setTicked] = useState<string[]>([])
  const groups = profiles.filter((p) => p.id !== profile.id && p.tasks.length > 0)
  const close = () => {
    setTicked([])
    onClose()
  }
  return (
    <Dialog open={open} onOpenChange={(next) => !next && close()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Import tasks</DialogTitle>
          <DialogDescription>Copies name, instructions, model and effort into {profile.name}.</DialogDescription>
        </DialogHeader>
        <div className="flex max-h-[50vh] flex-col gap-3 overflow-y-auto">
          {groups.map((group) => (
            <section key={group.id} aria-label={group.name}>
              <h3 className="mb-1 flex items-center gap-1.5 text-xs text-muted-foreground">
                <ProfileBadge profile={group} />
                {group.name}
              </h3>
              <div className="divide-y">
                {group.tasks.map((task) => {
                  const key = `${group.id}\n${task.id}`
                  const pick = modelOf(group, task)
                  const off = !profile.connectors.includes(pick.connectorId)
                  const label = task.name.trim() || "Unnamed task"
                  return (
                    <label key={key} className="flex cursor-pointer items-start gap-2.5 py-2">
                      <Checkbox
                        className="mt-0.5"
                        checked={ticked.includes(key)}
                        onCheckedChange={(on) => setTicked(on ? [...ticked, key] : ticked.filter((k) => k !== key))}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate">{label}</span>
                        {off && (
                          <span className="block text-xs text-amber-500">
                            {connectors.find((c) => c.id === pick.connectorId)?.name ?? pick.connectorId} is off in {profile.name}. Gets{" "}
                            {pickText(profile.standard, lists, connectors)}.
                          </span>
                        )}
                      </span>
                      <span className="shrink-0 text-xs text-muted-foreground">{pickText(pick, lists, connectors)}</span>
                    </label>
                  )
                })}
              </div>
            </section>
          ))}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button
            disabled={ticked.length === 0}
            onClick={() => {
              void importTasks(
                profile.id,
                ticked.map((key) => {
                  const [profileId, taskId] = key.split("\n")
                  return { profileId, taskId }
                })
              )
              close()
            }}
          >
            Import {ticked.length} {ticked.length === 1 ? "task" : "tasks"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
