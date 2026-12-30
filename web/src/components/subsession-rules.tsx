import { useState } from "react"
import { ChevronRightIcon, PlusIcon } from "lucide-react"

import { ModelPicker, useModelLists, type ModelLists } from "@/components/model-picker"
import { ProfileDot, ProfilesError } from "@/components/profile-menu"
import { SettingRow, SettingsGroup, SettingsPage } from "@/components/settings-parts"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import type { ConnectorInfo } from "@/lib/agent"
import { addTask, changeProfile, changeShared, changeTask, removeTask, useProfiles, type Profile, type Task } from "@/lib/profiles"
import { useSearching } from "@/lib/settings-search"
import { cn } from "@/lib/utils"

const ENABLE = "Let agents start subsessions"
const ABOUT = "Agents can start a session of any agent that works next to theirs, and get its last reply when it is done."

/** The first column stays in place while the profiles scroll sideways. */
const TASK_COLUMN = "sticky left-0 z-[1] bg-popover text-left font-normal"
/** The narrowest table: the task column and one column per profile. */
const tableWidth = (profiles: number) => `calc(var(--spacing) * ${38 + 44 * profiles})`

type Props = ModelLists & { connectors: ConnectorInfo[] }

/** The switch for subsessions, and the model that every profile has for each task. */
export function SubsessionRules({ connectors, ...lists }: Props) {
  const { subsessions: enabled, tasks, profiles, error } = useProfiles()
  const searching = useSearching()
  /** The expanded task; `added`: it is new, so its name gets the focus. */
  const [open, setOpen] = useState<{ id: string; added: boolean } | null>(null)
  const shown = enabled && !searching ? connectors.filter((c) => profiles.some((p) => p.connectors.includes(c.id))) : []
  useModelLists(shown.map((c) => c.id), lists)
  const toggle = (
    <Switch aria-label={ENABLE} checked={enabled} onCheckedChange={(on) => void changeShared({ subsessions: on })} />
  )
  if (error) return <ProfilesError title="Subsession rules" error={error} />
  if (searching) {
    const words = ["Tasks", ...profiles.map((p) => p.name), ...tasks.map((t) => t.name)].join(" ")
    return (
      <SettingsPage title="Subsession rules">
        <SettingsGroup>
          <SettingRow name={ENABLE} info={ABOUT} keywords={words}>
            {toggle}
          </SettingRow>
        </SettingsGroup>
      </SettingsPage>
    )
  }
  const picker = (profile: Profile, label: string, task: Task) => (
    <ModelPicker
      models={lists.models}
      listRefresh={lists.listRefresh}
      efforts={lists.efforts}
      onRequestEfforts={lists.onRequestEfforts}
      connectors={connectors.filter((c) => profile.connectors.includes(c.id))}
      label={`${label} in ${profile.name}`}
      value={profile.tasks[task.id]}
      fallback={profile.standard}
      onChange={(next) => void changeProfile(profile.id, { tasks: { [task.id]: next } })}
    />
  )
  return (
    <section aria-label="Subsession rules" className="flex flex-col gap-4">
      {/* The switch is the page's heading. */}
      <div className="sticky top-0 z-10 bg-popover">
        <div className="flex min-h-7 items-center gap-3 pr-8">
          <h2 className="min-w-0 flex-1 text-base font-medium">{ENABLE}</h2>
          {toggle}
        </div>
        {enabled && <p className="text-muted-foreground">Each model profile has its own model for a task.</p>}
      </div>
      {enabled && (
        <div className="flex flex-col items-start gap-2">
          {/* The scroll padding keeps a focused picker out from under the task column. */}
          <div className="@container w-full scroll-pl-38 overflow-x-auto">
            <table className="w-full table-fixed border-collapse" style={{ minWidth: tableWidth(profiles.length) }}>
              <thead>
                <tr className="h-9 border-b text-muted-foreground">
                  <th scope="col" className={cn(TASK_COLUMN, "w-38")}>
                    Task
                  </th>
                  {profiles.map((p) => (
                    <th key={p.id} scope="col" className="px-1.5 text-left font-normal">
                      <span className="flex items-center gap-1.5" title={p.name}>
                        <ProfileDot color={p.color} />
                        <span className="truncate">{p.name}</span>
                      </span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {tasks.map((task) => (
                  <TaskRows
                    key={task.id}
                    task={task}
                    profiles={profiles}
                    picker={picker}
                    open={open?.id === task.id}
                    added={open?.id === task.id && open.added}
                    onToggle={() => setOpen(open?.id === task.id ? null : { id: task.id, added: false })}
                  />
                ))}
              </tbody>
            </table>
          </div>
          {tasks.length === 0 && (
            <p className="py-1 text-muted-foreground">No tasks yet. The agent decides when to use a subsession.</p>
          )}
          <Button
            variant="ghost"
            size="sm"
            className="-ml-2.5 font-normal text-muted-foreground"
            onClick={() => setOpen({ id: addTask(), added: true })}
          >
            <PlusIcon />
            Add task
          </Button>
        </div>
      )}
    </section>
  )
}

/** A task's row with its models, and one below it with its name and instructions when it is open. */
function TaskRows({
  task,
  profiles,
  picker,
  open,
  added,
  onToggle,
}: {
  task: Task
  profiles: Profile[]
  picker: (profile: Profile, label: string, task: Task) => React.ReactNode
  open: boolean
  added: boolean
  onToggle: () => void
}) {
  const name = task.name.trim() || "Unnamed task"
  return (
    <>
      <tr className={cn("h-11", !open && "border-b")}>
        <th scope="row" className={TASK_COLUMN}>
          <div className="flex items-center pr-2">
            <button
              type="button"
              aria-expanded={open}
              aria-label={name}
              title={open ? undefined : name}
              onClick={onToggle}
              className={cn(
                "flex h-8 min-w-0 items-center gap-1.5 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset",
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
                onChange={(event) => void changeTask(task.id, { name: event.target.value })}
                placeholder="Task name"
                aria-label="Task name"
                maxLength={200}
                className="h-7 min-w-0 flex-1 border-transparent bg-muted px-1.5 dark:bg-muted"
              />
            )}
          </div>
        </th>
        {profiles.map((p) => (
          <td key={p.id}>{picker(p, name, task)}</td>
        ))}
      </tr>
      {open && (
        <tr className="border-b">
          <td colSpan={profiles.length + 1} className="p-0">
            {/* As wide as what is visible of the table, and in place while it scrolls. */}
            <div className="sticky left-0 flex w-[100cqw] items-start gap-2 pb-3 pl-5.5">
              <Textarea
                value={task.instructions ?? ""}
                onChange={(event) => void changeTask(task.id, { instructions: event.target.value })}
                placeholder="Instructions for the agent (optional)"
                aria-label="Instructions"
                maxLength={4000}
                className="min-h-9 border-transparent bg-muted dark:bg-muted"
              />
              <Button variant="ghost" className="shrink-0 text-muted-foreground" onClick={() => void removeTask(task.id)}>
                Remove
              </Button>
            </div>
          </td>
        </tr>
      )}
    </>
  )
}
