import { useEffect, useRef, useState } from "react"

import { AgentIcon } from "@/components/agent-icon"
import { TRIGGER } from "@/components/choice-select"
import { Button } from "@/components/ui/button"
import {
  Combobox,
  ComboboxCollection,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxGroup,
  ComboboxInput,
  ComboboxItem,
  ComboboxLabel,
  ComboboxList,
  ComboboxTrigger,
} from "@/components/ui/combobox"
import type { Choice, ChoiceList, ConnectorInfo, ListRefresh } from "@/lib/agent"
import type { ModelPick } from "@/lib/profiles"
import { cn } from "@/lib/utils"

/** The connectors' models and their efforts, as last reported. */
export interface ModelLists {
  models: Record<string, ChoiceList>
  listRefresh: Record<string, ListRefresh>
  onRefreshLists: (connectorId: string) => void
  /** Effort levels by "connector\nmodel", once asked for. */
  efforts: Record<string, Choice[]>
  onRequestEfforts: (connectorId: string, model: string) => void
}

/**
 * Asks these connectors, those that are on in a profile on screen, for their models when they are not
 * known yet: each once while the page is open, whether it answers or not. The picker shows ids until then.
 */
export function useModelLists(connectorIds: string[], { models, listRefresh, onRefreshLists }: ModelLists) {
  const asked = useRef(new Set<string>())
  useEffect(() => {
    for (const id of connectorIds) {
      if (models[id] || asked.current.has(id)) continue
      asked.current.add(id)
      if (listRefresh[id]?.status !== "working") onRefreshLists(id)
    }
  }, [connectorIds, models, listRefresh, onRefreshLists])
}

/** The choice that clears a task's own model. */
const SAME = "Same as default model"

interface ModelChoice {
  /** None: no model of its own. */
  connectorId?: string
  /** None: the connector chooses it. */
  model?: string
  name: string
}

const chosenBy = (connectorName: string) => `Chosen by ${connectorName}`
const capitalized = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

/**
 * A model with its effort, in one picker: the models of these connectors in one searchable list,
 * grouped by connector, and under it the efforts of the chosen one.
 */
export function ModelPicker({
  connectors,
  models,
  listRefresh,
  efforts,
  onRequestEfforts,
  value,
  onChange,
  fallback,
  label,
  className,
}: Omit<ModelLists, "onRefreshLists"> & {
  /** To pick from. */
  connectors: ConnectorInfo[]
  /** What the model is for. */
  label: string
  /** None: the `fallback`. */
  value: ModelPick | undefined
  /** null: cleared, which only one with a `fallback` can be. */
  onChange: (next: ModelPick | null) => void
  /** The profile's default model, for a task: shown muted while the task has none of its own. */
  fallback?: ModelPick
  /** Classes for the trigger. */
  className?: string
}) {
  const [open, setOpen] = useState(false)
  /** A model was just picked whose effort can be picked too: the list stays open. */
  const stays = useRef(false)
  const { connectorId, model, effort } = value ?? fallback ?? {}
  const offered = models[connectorId ?? ""]?.choices ?? []
  // The server lets the connector choose instead (rulesOf, applyStandard).
  const missing = model !== undefined && offered.length > 0 && !offered.some((c) => c.id === model)
  useEffect(() => {
    if (connectorId && model && !missing) onRequestEfforts(connectorId, model)
  }, [connectorId, model, missing, onRequestEfforts])
  const steps = efforts[`${connectorId}\n${model}`] ?? []

  const groups = [
    ...(fallback ? [{ value: "none", connector: null, items: [{ name: SAME }] as ModelChoice[] }] : []),
    ...connectors.map((connector) => ({
      value: connector.name,
      connector,
      items: [
        { connectorId: connector.id, name: chosenBy(connector.name) },
        ...(models[connector.id]?.choices ?? []).map((c) => ({ connectorId: connector.id, model: c.id, name: c.name })),
      ] as ModelChoice[],
    })),
  ]
  const current = groups.flatMap((g) => g.items).find((c) => c.connectorId === value?.connectorId && c.model === value?.model)
  const effortName = effort && (steps.find((s) => s.id === effort)?.name ?? capitalized(effort))
  const connectorName = connectors.find((c) => c.id === connectorId)?.name ?? connectorId ?? ""
  const modelName = model ? (offered.find((c) => c.id === model)?.name ?? model) : chosenBy(connectorName)
  const name = effortName ? `${modelName}, ${effortName}` : modelName
  const title = `${value ? "" : "Default model, "}${connectorName}: ${name}`

  return (
    <>
      <Combobox
        items={groups}
        value={current ?? null}
        itemToStringLabel={(c: ModelChoice) => c.name}
        isItemEqualToValue={(a: ModelChoice, b: ModelChoice) => a.connectorId === b.connectorId && a.model === b.model}
        onValueChange={(next: ModelChoice | null) => {
          if (!next) return
          // Not after the choice that clears it, and not after a model that is known to have no efforts.
          stays.current = next.model !== undefined && efforts[`${next.connectorId}\n${next.model}`]?.length !== 0
          onChange(next.connectorId ? { connectorId: next.connectorId, model: next.model } : null)
        }}
        open={open}
        onOpenChange={(next, details) => {
          const stay = stays.current
          stays.current = false
          if (!next && stay && details.reason === "item-press") return
          setOpen(next)
        }}
        autoHighlight
      >
        <ComboboxTrigger
          aria-label={`Model for ${label}: ${title}`}
          title={title}
          className={cn(TRIGGER, "w-full max-w-full border-transparent bg-transparent px-1.5 dark:bg-transparent", className)}
        >
          {connectorId && <AgentIcon connectorId={connectorId} className={cn("size-4 shrink-0", !value && "opacity-50 grayscale")} />}
          <span className={cn("min-w-0 flex-1 truncate text-left", !value && "text-muted-foreground")}>{name}</span>
        </ComboboxTrigger>
        <ComboboxContent className="w-72 min-w-(--anchor-width) max-w-80">
          <ComboboxInput showTrigger={false} placeholder="Search…" aria-label="Search models" />
          <ComboboxEmpty>Nothing found.</ComboboxEmpty>
          <ComboboxList>
            {(group: (typeof groups)[number]) => (
              <ComboboxGroup key={group.value} items={group.items}>
                {group.connector && (
                  <ComboboxLabel className="flex items-center gap-2">
                    <AgentIcon connectorId={group.connector.id} className="size-4 shrink-0" />
                    <span className="truncate">{group.value}</span>
                    {listRefresh[group.connector.id]?.status === "working" && <span className="font-normal">Loading…</span>}
                  </ComboboxLabel>
                )}
                <ComboboxCollection>
                  {(c: ModelChoice) => (
                    <ComboboxItem key={c.model ?? ""} value={c}>
                      <span className="truncate">{c.name}</span>
                    </ComboboxItem>
                  )}
                </ComboboxCollection>
              </ComboboxGroup>
            )}
          </ComboboxList>
          {value && !missing && steps.length > 0 && (
            <div role="group" aria-label="Effort" className="flex flex-wrap items-center gap-0.5 border-t p-1.5">
              <span className="px-1 text-xs text-muted-foreground">Effort</span>
              {[{ id: undefined, name: "Default" }, ...steps].map((step) => (
                <Button
                  key={step.id ?? ""}
                  variant={effort === step.id ? "secondary" : "ghost"}
                  size="xs"
                  aria-pressed={effort === step.id}
                  onClick={() => {
                    onChange({ ...value, effort: step.id })
                    setOpen(false)
                  }}
                >
                  {step.name}
                </Button>
              ))}
            </div>
          )}
        </ComboboxContent>
      </Combobox>
      {value && missing && (
        <p role="status" className="truncate px-1.5 text-xs text-muted-foreground" title={`${connectorName} does not offer this model any more, so it chooses one`}>
          Missing, so {connectorName} chooses
        </p>
      )}
    </>
  )
}
