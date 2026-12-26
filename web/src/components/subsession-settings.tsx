import { useEffect } from "react"
import { PlusIcon, Trash2Icon } from "lucide-react"

import { ChoiceSelect } from "@/components/choice-select"
import { SettingRow, SettingsGroup, SettingsPage } from "@/components/settings-parts"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import type { Choice, ChoiceList, ConnectorInfo, ListRefresh } from "@/lib/agent"
import { setSetting, useSetting, type SubsessionRule } from "@/lib/settings"
import { useSearching } from "@/lib/settings-search"

/** The select's value for "the connector's own default". */
const DEFAULT = "default-of-connector"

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
  const searching = useSearching()
  const save = (next: SubsessionRule[]) => setSetting("subsessionRules", next)
  return (
    <SettingsPage
      title="Subsessions"
      info="Agents can start a session of any agent that works next to theirs, and get its last reply when it is done."
    >
      <SettingsGroup>
        <SettingRow name="Let agents start subsessions" info="A short note with every prompt tells the agent how.">
          <Switch
            aria-label="Let agents start subsessions"
            checked={enabled}
            onCheckedChange={(on) => setSetting("subsessions", on)}
          />
        </SettingRow>
      </SettingsGroup>
      {!searching && enabled && (
        <div className="flex flex-col gap-2">
          <p className="text-xs text-muted-foreground">
            Rules say which agent does a task. Every prompt names the tasks, so say in a few words when each applies.
          </p>
          {rules.map((rule, i) => (
            <Rule
              // Rules have no id; the fields are controlled, so the place is enough.
              key={i}
              {...props}
              number={i + 1}
              rule={rule}
              onChange={(next) => save(rules.map((r, j) => (j === i ? next : r)))}
              onRemove={() => save(rules.filter((_, j) => j !== i))}
            />
          ))}
          <Button
            variant="outline"
            size="sm"
            className="self-start"
            disabled={props.connectors.length === 0}
            onClick={() => save([...rules, { task: "", connectorId: props.connectors[0].id }])}
          >
            <PlusIcon />
            Add rule
          </Button>
        </div>
      )}
    </SettingsPage>
  )
}

function Rule({
  rule,
  number,
  onChange,
  onRemove,
  connectors,
  models,
  efforts,
  onRequestEfforts,
  onRefreshLists,
  listRefresh,
}: Props & { rule: SubsessionRule; number: number; onChange: (rule: SubsessionRule) => void; onRemove: () => void }) {
  const { connectorId, model, effort } = rule
  const list = models[connectorId]?.choices
  const levels = model ? efforts[`${connectorId}\n${model}`] : undefined
  useEffect(() => {
    if (model) onRequestEfforts(connectorId, model)
  }, [connectorId, model, onRequestEfforts])
  return (
    <div className="flex flex-col gap-2 rounded-lg border p-2" role="group" aria-label={`Rule ${number}`}>
      <div className="flex items-center gap-2">
        <Input
          value={rule.task}
          onChange={(event) => onChange({ ...rule, task: event.target.value })}
          placeholder="Task, e.g. code review"
          aria-label="Task"
          maxLength={200}
        />
        <Button variant="ghost" size="icon-sm" aria-label="Remove rule" title="Remove rule" onClick={onRemove}>
          <Trash2Icon />
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <ChoiceSelect
          label="Agent"
          choices={connectors}
          value={connectorId}
          placeholder="Agent"
          readOnly={false}
          // Another agent has other models.
          onChange={(id) => onChange({ task: rule.task, connectorId: id, instructions: rule.instructions })}
        />
        {list ? (
          <ChoiceSelect
            label="Model"
            choices={[{ id: DEFAULT, name: "Default model" }, ...list]}
            value={model ?? DEFAULT}
            placeholder="Default model"
            readOnly={false}
            searchable
            onChange={(id) =>
              onChange({ ...rule, model: id === DEFAULT ? undefined : id, effort: undefined })
            }
          />
        ) : (
          <Button
            variant="outline"
            size="sm"
            disabled={listRefresh[connectorId]?.status === "working"}
            onClick={() => onRefreshLists(connectorId)}
          >
            {listRefresh[connectorId]?.status === "working" ? "Loading models…" : "Load models"}
          </Button>
        )}
        {levels && levels.length > 0 && (
          <ChoiceSelect
            label="Effort"
            choices={[{ id: DEFAULT, name: "Default effort" }, ...levels]}
            value={effort ?? DEFAULT}
            placeholder="Default effort"
            readOnly={false}
            onChange={(id) => onChange({ ...rule, effort: id === DEFAULT ? undefined : id })}
          />
        )}
      </div>
      <Textarea
        value={rule.instructions ?? ""}
        onChange={(event) => onChange({ ...rule, instructions: event.target.value || undefined })}
        placeholder="Instructions for the agent (optional)"
        aria-label="Instructions"
        maxLength={4000}
        className="min-h-9"
      />
    </div>
  )
}
