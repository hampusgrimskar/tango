import { useEffect, useState } from "react"
import { GaugeIcon, PlusIcon, TextIcon, XIcon } from "lucide-react"

import { AgentIcon } from "@/components/agent-icon"
import { ChoiceSelect } from "@/components/choice-select"
import { SettingRow, SettingsGroup, SettingsPage } from "@/components/settings-parts"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import type { Choice, ChoiceList, ConnectorInfo, ListRefresh } from "@/lib/agent"
import { setSetting, useSetting, type SubsessionRule } from "@/lib/settings"
import { useSearching } from "@/lib/settings-search"
import { cn } from "@/lib/utils"

/** The select's value for "the connector's own default". */
const DEFAULT = "default-of-connector"
const ENABLE = "Let agents start subsessions"
const ABOUT = "Agents can start a session of any agent that works next to theirs, and get its last reply when it is done."

/** The columns' widths, shared by the header and the rules. Below `sm` the pickers wrap to a second line. */
const CONNECTOR_COLUMN = "sm:w-36"
const MODEL_COLUMN = "sm:w-32"
const EFFORT_COLUMN = "sm:w-28"
/** A picker without a box, until it is pointed at or has the focus. */
const PICKER = "w-fit max-w-full border-transparent bg-transparent px-1.5 sm:w-full dark:bg-transparent"

interface Props {
  connectors: ConnectorInfo[]
  models: Record<string, ChoiceList>
  efforts: Record<string, Choice[]>
  onRequestEfforts: (connectorId: string, model: string) => void
  onRefreshLists: (connectorId: string) => void
  listRefresh: Record<string, ListRefresh>
}

export function SubsessionSettings(props: Props) {
  const enabled = useSetting("subsessions") ?? true
  const rules = useSetting("subsessionRules") ?? []
  const instructions = useSetting("subsessionInstructions") ?? ""
  const searching = useSearching()
  const save = (next: SubsessionRule[]) => setSetting("subsessionRules", next)
  // The rule whose instructions are shown, by place.
  const [open, setOpen] = useState<number | null>(null)
  const remove = (i: number) => {
    setOpen(open === null || open === i ? null : open > i ? open - 1 : open)
    save(rules.filter((_, j) => j !== i))
  }
  const toggle = (
    <Switch
      aria-label={ENABLE}
      checked={enabled}
      onCheckedChange={(on) => setSetting("subsessions", on)}
    />
  )
  if (searching) {
    return (
      <SettingsPage title="Subsessions">
        <SettingsGroup>
          <SettingRow name={ENABLE} info={ABOUT}>
            {toggle}
          </SettingRow>
        </SettingsGroup>
      </SettingsPage>
    )
  }
  return (
    <section aria-label="Subsessions" className="flex flex-col gap-4">
      {/* The switch is the page's heading. */}
      <div className="sticky top-0 z-10 bg-popover">
        <div className="flex min-h-7 items-center gap-3 max-sm:pr-8">
          <h2 className="min-w-0 flex-1 text-base font-medium">{ENABLE}</h2>
          {toggle}
        </div>
        <p className="text-muted-foreground">
          Rules choose who does what. Tasks are added to every prompt, so keep them short.
        </p>
      </div>
      {enabled && (
        <div className="flex flex-col gap-1.5">
          <label htmlFor="subsession-instructions" className="text-xs text-muted-foreground">
            Instructions for the main session
          </label>
          <Textarea
            id="subsession-instructions"
            value={instructions}
            onChange={(event) => setSetting("subsessionInstructions", event.target.value)}
            placeholder="How the main session should use subsessions, e.g. estimate the task first, then pick the rule"
            maxLength={4000}
            className="min-h-16"
          />
          <p className="text-xs text-muted-foreground">Sent with every prompt, so keep them short.</p>
        </div>
      )}
      {enabled && (
        <div className="flex flex-col gap-2">
          {rules.length === 0 ? (
            <p className="border-y py-3 text-muted-foreground">
              No rules yet. The agent decides when to use a subsession.
            </p>
          ) : (
            <div className="divide-y border-b">
              <div aria-hidden className="hidden sm:block">
                <div className="-mx-1.5 flex items-center gap-1 py-1.5 text-xs text-muted-foreground">
                  <span className="min-w-0 flex-1 px-1.5">Task</span>
                  <span className={cn("px-1.5", CONNECTOR_COLUMN)}>Connector</span>
                  <span className={cn("px-1.5", MODEL_COLUMN)}>Model</span>
                  <span className={cn("px-1.5", EFFORT_COLUMN)}>Effort</span>
                  {/* The width of the two buttons of a rule. */}
                  <span className="w-15" />
                </div>
              </div>
              {rules.map((rule, i) => (
                <Rule
                  // Rules have no id; the fields are controlled, so the place is enough.
                  key={i}
                  {...props}
                  number={i + 1}
                  rule={rule}
                  open={open === i}
                  onToggle={() => setOpen(open === i ? null : i)}
                  onChange={(next) => save(rules.map((r, j) => (j === i ? next : r)))}
                  onRemove={() => remove(i)}
                />
              ))}
            </div>
          )}
          <Button
            variant="ghost"
            size="sm"
            className="-ml-2.5 self-start text-muted-foreground"
            disabled={props.connectors.length === 0}
            onClick={() => save([...rules, { task: "", connectorId: props.connectors[0].id }])}
          >
            <PlusIcon />
            Add rule
          </Button>
        </div>
      )}
    </section>
  )
}

function Rule({
  rule,
  number,
  open,
  onToggle,
  onChange,
  onRemove,
  connectors,
  models,
  efforts,
  onRequestEfforts,
  onRefreshLists,
  listRefresh,
}: Props & {
  rule: SubsessionRule
  number: number
  /** Whether the instructions are shown. */
  open: boolean
  onToggle: () => void
  onChange: (rule: SubsessionRule) => void
  onRemove: () => void
}) {
  const { connectorId, model, effort } = rule
  const list = models[connectorId]?.choices
  const levels = model ? efforts[`${connectorId}\n${model}`] : undefined
  useEffect(() => {
    if (model) onRequestEfforts(connectorId, model)
  }, [connectorId, model, onRequestEfforts])
  const loading = listRefresh[connectorId]?.status === "working"
  return (
    <div className="flex flex-col gap-1.5 py-2" role="group" aria-label={`Rule ${number}`}>
      <div className="-mx-1.5 flex flex-wrap items-center gap-1">
        <Input
          value={rule.task}
          onChange={(event) => onChange({ ...rule, task: event.target.value })}
          placeholder="e.g. code review"
          aria-label="Task"
          title={rule.task || undefined}
          maxLength={200}
          className="h-7 w-auto flex-1 truncate border-transparent bg-transparent px-1.5 hover:border-input"
        />
        <div className="order-last flex basis-full flex-wrap items-center gap-1 sm:order-none sm:basis-auto">
          <div className={cn("min-w-0", CONNECTOR_COLUMN)}>
            <ChoiceSelect
              label="Connector"
              choices={connectors}
              value={connectorId}
              placeholder="Connector"
              icon={<AgentIcon connectorId={connectorId} className="size-4 shrink-0" />}
              readOnly={false}
              className={PICKER}
              // Another connector has other models.
              onChange={(id) => onChange({ task: rule.task, connectorId: id, instructions: rule.instructions })}
            />
          </div>
          <div className={cn("min-w-0", MODEL_COLUMN)}>
            {list ? (
              <ChoiceSelect
                label="Model"
                choices={[{ id: DEFAULT, name: "Default model" }, ...list]}
                value={model ?? DEFAULT}
                placeholder="Default model"
                readOnly={false}
                searchable
                className={PICKER}
                onChange={(id) =>
                  onChange({ ...rule, model: id === DEFAULT ? undefined : id, effort: undefined })
                }
              />
            ) : (
              <Button variant="ghost" size="sm" disabled={loading} onClick={() => onRefreshLists(connectorId)}>
                {loading ? "Loading…" : "Load models"}
              </Button>
            )}
          </div>
          <div className={cn("min-w-0", EFFORT_COLUMN)}>
            {levels && levels.length > 0 && (
              <ChoiceSelect
                label="Effort"
                icon={<GaugeIcon aria-hidden className="size-4 text-muted-foreground" />}
                choices={[{ id: DEFAULT, name: "Default" }, ...levels]}
                value={effort ?? DEFAULT}
                placeholder="Default"
                readOnly={false}
                className={PICKER}
                onChange={(id) => onChange({ ...rule, effort: id === DEFAULT ? undefined : id })}
              />
            )}
          </div>
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Instructions"
          title={rule.instructions ? "Instructions" : "Add instructions"}
          aria-expanded={open}
          className={cn(!rule.instructions && "text-muted-foreground/50")}
          onClick={onToggle}
        >
          <TextIcon />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Remove rule"
          title="Remove rule"
          className="text-muted-foreground"
          onClick={onRemove}
        >
          <XIcon />
        </Button>
      </div>
      {open && (
        <Textarea
          autoFocus
          value={rule.instructions ?? ""}
          onChange={(event) => onChange({ ...rule, instructions: event.target.value || undefined })}
          placeholder="Instructions for the agent (optional)"
          aria-label="Instructions"
          maxLength={4000}
          className="min-h-9"
        />
      )}
    </div>
  )
}
