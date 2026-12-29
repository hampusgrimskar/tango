import { useEffect, useState } from "react"
import { StarIcon } from "lucide-react"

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
import { AgentIcon } from "@/components/agent-icon"
import type { ChoiceList, ConfigOption, ConnectorInfo } from "@/lib/agent"
import { useFavouriteModels } from "@/lib/favourite-models"

interface ModelSelectProps {
  /** The profile whose stars show; without one the first profile. */
  profileId?: string
  connectorId: string | null
  /** The session's model option and its effort option; either may be missing. */
  model: ConfigOption | null
  effort: ConfigOption | null
  /** Read-only rather than disabled: InputGroup dims itself when any child is disabled. */
  readOnly: boolean
  onChange: (optionId: string, value: string) => void
  /** The agents of the app and every agent's model list: the other agents' starred models are listed too. */
  connectors: ConnectorInfo[]
  models: Record<string, ChoiceList>
  /** A model of another agent was picked: the conversation goes on with that agent. */
  onSwitch: (connectorId: string, modelId: string) => void
  /** The session's own agent may not run: only the other agents' models can be picked, to go on with one. */
  blocked?: boolean
}

// A ghost button, like the prompt bar's icon buttons (Button variant "ghost", size "sm"): no border;
// a background on hover and while the menu is open. No chevron: the brighter model name marks it.
const TRIGGER =
  "flex h-7 w-fit max-w-72 items-center gap-1.5 rounded-[min(var(--radius-md),12px)] bg-transparent px-2.5 py-2 text-sm whitespace-nowrap transition-colors outline-none select-none hover:bg-muted hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 aria-disabled:opacity-50 dark:hover:bg-muted/50 [&_svg]:pointer-events-none [&_svg]:shrink-0"

const nameOf = (option: ConfigOption | null) =>
  option?.choices.find((c) => c.id === option.currentId)?.name ?? null

/** How long to wait for a picked model's effort levels before the menu closes without them. */
const EFFORT_WAIT_MS = 1000

// Model rows: the favourite star at the far right, the check of the current model to its left, in
// the same two columns on every row (also the other agents' rows, which have no check).
const STAR_ROW = "pr-12 [&>[data-slot=dropdown-menu-radio-item-indicator]]:right-7"
const STAR = "absolute right-2.5 size-3 fill-tg-star text-tg-star"

/**
 * The model and effort picker of the prompt bar, one button (the model name, then the effort in grey) with both
 * lists in its menu. The models starred in the settings come first, marked with a star, with the
 * current one; "Show more models…" lists the others too. Without stars all models are listed.
 * Picking a model keeps the menu open (the effort levels may change with it), picking an effort
 * closes it, as does picking a model without effort levels.
 */
export function ModelSelect({
  connectorId,
  model: ownModel,
  effort: ownEffort,
  readOnly,
  onChange,
  connectors,
  models,
  onSwitch,
  profileId,
  blocked = false,
}: ModelSelectProps) {
  const model = blocked ? null : ownModel
  const effort = blocked ? null : ownEffort
  const { favourites } = useFavouriteModels(profileId)
  const [open, setOpen] = useState(false)
  const [all, setAll] = useState(false)
  const starred = (connectorId && favourites[connectorId]) || []
  const choices = model?.choices ?? []
  // In the agent's order; the current model always, so the menu shows what is picked.
  const short = choices.filter((c) => starred.includes(c.id) || c.id === model?.currentId)
  const hasMore = starred.length > 0 && short.length < choices.length
  const shown = hasMore && !all ? short : choices
  // The starred models of the other agents, in the order of their lists.
  const others = connectors
    .filter((c) => c.id !== connectorId)
    .map((c) => ({
      connector: c,
      choices: (models[c.id]?.choices ?? []).filter((m) => blocked || (favourites[c.id] ?? []).includes(m.id)),
    }))
    .filter((o) => o.choices.length > 0)
  // With models of several agents in the list, each row shows its agent's logo.
  const logos = others.length > 0 && connectorId !== null && !blocked
  const effortName = nameOf(effort)
  const label = [model?.name, effort?.name].filter(Boolean).join(" and ")
  /**
   * The model just picked in the open menu: once the session reports it, the menu closes if that
   * model has no effort to pick. Kiro reports the new model's effort levels shortly after the
   * model itself, so it waits a moment for them first.
   */
  const [picked, setPicked] = useState<string | null>(null)
  const pickedIsCurrent = picked !== null && model?.currentId === picked
  useEffect(() => {
    if (!pickedIsCurrent || effort) return
    const timer = setTimeout(() => {
      setPicked(null)
      setOpen(false)
    }, EFFORT_WAIT_MS)
    return () => clearTimeout(timer)
  }, [pickedIsCurrent, effort])

  return (
    <DropdownMenu
      open={open && !readOnly}
      onOpenChange={(next) => {
        setOpen(next)
        // Short again the next time it opens.
        if (!next) {
          setAll(false)
          setPicked(null)
        }
      }}
    >
      <DropdownMenuTrigger
        aria-label={label}
        title={label}
        aria-disabled={readOnly || undefined}
        className={TRIGGER}
      >
        {/* Which agent the conversation uses: its logo, before its model. */}
        {connectorId && !blocked && <AgentIcon connectorId={connectorId} className="size-3.5 shrink-0" />}
        {/* The first name is bright, also an effort on its own; the prompt bar's text is grey. */}
        <span className="min-w-0 truncate text-foreground">
          {blocked ? "Pick an agent" : (nameOf(model) ?? (model ? "Default" : effortName))}
        </span>
        {model && effortName && <span className="shrink-0 text-muted-foreground">{effortName}</span>}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" side="top" className="max-h-96 w-auto min-w-56 max-w-80">
        {model && (
          <DropdownMenuGroup>
            <DropdownMenuLabel>{model.name}</DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={model.currentId}
              onValueChange={(value: string) => {
                if (value === model.currentId) return
                setPicked(value)
                onChange(model.id, value)
              }}
            >
              {shown.map((c) => (
                <DropdownMenuRadioItem key={c.id} value={c.id} title={c.description} className={STAR_ROW}>
                  {logos && <AgentIcon connectorId={connectorId} className="size-3.5 shrink-0" />}
                  <span className="min-w-0 truncate">{c.name}</span>
                  {starred.includes(c.id) && <StarIcon aria-label="Favourite" className={STAR} />}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
            {hasMore && (
              <DropdownMenuItem
                closeOnClick={false}
                onClick={() => setAll(!all)}
                className="text-muted-foreground"
              >
                {all ? "Show fewer models" : "Show more models…"}
              </DropdownMenuItem>
            )}
          </DropdownMenuGroup>
        )}
        {(model || blocked) &&
          others.map(({ connector, choices: list }, index) => (
            <DropdownMenuGroup key={connector.id}>
              {(model || index > 0) && <DropdownMenuSeparator />}
              <DropdownMenuLabel>{connector.name}</DropdownMenuLabel>
              {list.map((c) => (
                <DropdownMenuItem
                  key={c.id}
                  title={c.description ?? `Continue this conversation with ${connector.name}`}
                  onClick={() => onSwitch(connector.id, c.id)}
                  className={STAR_ROW}
                >
                  <AgentIcon connectorId={connector.id} className="size-3.5 shrink-0" />
                  <span className="min-w-0 truncate">{c.name}</span>
                  {(favourites[connector.id] ?? []).includes(c.id) && <StarIcon aria-label="Favourite" className={STAR} />}
                </DropdownMenuItem>
              ))}
            </DropdownMenuGroup>
          ))}
        {model && effort && <DropdownMenuSeparator />}
        {effort && (
          <DropdownMenuGroup>
            <DropdownMenuLabel>{effort.name}</DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={effort.currentId}
              onValueChange={(value: string) => value !== effort.currentId && onChange(effort.id, value)}
            >
              {effort.choices.map((c) => (
                // The last pick of the menu: it closes.
                <DropdownMenuRadioItem key={c.id} value={c.id} title={c.description} closeOnClick>
                  <span className="min-w-0 truncate">{c.name}</span>
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuGroup>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
