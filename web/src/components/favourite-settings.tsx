import { useEffect, useRef, useState } from "react"
import { RefreshCwIcon, StarIcon } from "lucide-react"

import { AgentIcon } from "@/components/agent-icon"
import { ListBar, SettingsGroup, SettingsPage } from "@/components/settings-parts"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import type { ChoiceList, ConnectorInfo, ListRefresh } from "@/lib/agent"
import { useFavourites, type FavouriteKind } from "@/lib/favourite-models"
import { getSetting } from "@/lib/settings"
import { useSearching, useSettingMatch } from "@/lib/settings-search"
import { cn } from "@/lib/utils"

/** What the Models and Agents pages say. */
const TEXT = {
  favouriteModels: {
    title: "Models",
    noun: "models",
    info: "Starred models come first in the model picker, the others under “Show more models…”. Without stars it shows all.",
    empty: (name: string) => `No models known yet. Refresh to ask ${name}.`,
    none: (name: string) => `${name} reported no models.`,
  },
  favouriteAgents: {
    title: "Agents",
    noun: "agents",
    info: "Starred agents come first in the agent picker, the others under “Show more agents…”. A project's own agents are in the picker only.",
    empty: (name: string) => `Asking ${name} for its agents…`,
    none: (name: string) =>
      name === "Claude Code" ? "No custom agents in ~/.claude/agents." : `${name} reported no agents.`,
  },
} as const

interface FavouriteSettingsProps {
  kind: FavouriteKind
  connectors: ConnectorInfo[]
  lists: Record<string, ChoiceList>
  listRefresh: Record<string, ListRefresh>
  onRefresh: (connectorId: string) => void
  /** The profile whose stars the page edits. */
  profileId: string | undefined
  subtitle?: string
}

/**
 * The Models or Agents page: one connector's list at a time, with a star per row. Agent lists come
 * only from a refresh (in the home folder), so the page asks for a missing one once by itself. The
 * search looks through the lists of all connectors, and starts none.
 */
export function FavouriteSettings({ kind, connectors, lists, listRefresh, onRefresh, profileId, subtitle }: FavouriteSettingsProps) {
  const text = TEXT[kind]
  const searching = useSearching()
  const [chosen, setChosen] = useState(() => getSetting("lastConnector"))
  const [filter, setFilter] = useState("")
  const connector = connectors.find((c) => c.id === chosen) ?? connectors[0]
  const id = connector?.id
  const list = id ? lists[id] : undefined
  const refresh = id ? listRefresh[id] : undefined

  const asked = useRef(new Set<string>())
  useEffect(() => {
    if (kind !== "favouriteAgents" || searching || !id || list || refresh || asked.current.has(id)) return
    asked.current.add(id)
    onRefresh(id)
  }, [kind, searching, id, list, refresh, onRefresh])

  if (searching) {
    return (
      <SettingsPage title={text.title} subtitle={subtitle}>
        {connectors.map((c) => (
          <SettingsGroup key={c.id} title={c.name}>
            <FavouriteList profileId={profileId} kind={kind} connectorId={c.id} list={lists[c.id]} filter="" />
          </SettingsGroup>
        ))}
      </SettingsPage>
    )
  }
  if (!connector) return <SettingsPage title={text.title} subtitle={subtitle}>{null}</SettingsPage>

  const working = refresh?.status === "working"
  const updated =
    list &&
    new Date(list.updatedAt).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })
  const shown = list?.choices.some((c) => includes(c, filter))
  return (
    <SettingsPage title={text.title} info={text.info} subtitle={subtitle}>
      <div role="group" aria-label="Connector" className="mb-3 flex w-fit max-w-full flex-wrap gap-0.5">
        {connectors.map((c) => (
          <button
            key={c.id}
            type="button"
            aria-pressed={c === connector}
            onClick={() => {
              setChosen(c.id)
              setFilter("")
            }}
            className={cn(
              "flex items-center gap-1.5 rounded-md px-2.5 py-1 outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
              c === connector ? "bg-muted font-medium" : "text-muted-foreground hover:text-foreground"
            )}
          >
            <AgentIcon connectorId={c.id} className="size-4 shrink-0" />
            {c.name}
          </button>
        ))}
      </div>
      <ListBar
        value={filter}
        onChange={setFilter}
        placeholder={list ? `Filter ${list.choices.length} ${text.noun}` : `Filter ${text.noun}`}
      >
        <Button
          variant="secondary"
          disabled={working}
          onClick={() => onRefresh(connector.id)}
          title={`${updated ? `Updated ${updated}. ` : ""}Starts ${connector.name} briefly to ask for its models and agents.`}
        >
          {working ? <Spinner /> : <RefreshCwIcon />}
          Refresh
        </Button>
      </ListBar>
      {refresh?.status === "error" && (
        <p role="alert" className="mb-3 text-xs text-destructive">
          {refresh.error}
        </p>
      )}
      {shown ? (
        <SettingsGroup>
          <FavouriteList key={connector.id} profileId={profileId} kind={kind} connectorId={connector.id} list={list} filter={filter} />
        </SettingsGroup>
      ) : (
        <p className="text-muted-foreground">
          {list?.choices.length
            ? `No ${text.noun} match.`
            : list
              ? text.none(connector.name)
              : refresh?.status === "error"
                ? null
                : text.empty(connector.name)}
        </p>
      )}
    </SettingsPage>
  )
}

const includes = (item: { id: string; name: string }, filter: string) =>
  `${item.name} ${item.id}`.toLowerCase().includes(filter.trim().toLowerCase())

/** The rows of one connector's list, the starred first. */
function FavouriteList({
  profileId,
  kind,
  connectorId,
  list,
  filter,
}: {
  profileId: string | undefined
  kind: FavouriteKind
  connectorId: string
  list: ChoiceList | undefined
  filter: string
}) {
  const { favourites, toggle } = useFavourites(kind, profileId)
  const matches = useSettingMatch()
  const starred = favourites[connectorId] ?? []
  // The order is that of the stars when the list opened: a row must not move away when clicked.
  const [first] = useState(starred)
  const rank = (id: string) => (first.includes(id) ? 0 : 1)
  return (list?.choices ?? [])
    .filter((item) => includes(item, filter) && matches(`${item.name} ${item.id}`))
    .sort((a, b) => rank(a.id) - rank(b.id))
    .map((item) => {
      const on = starred.includes(item.id)
      return (
        <button
          key={item.id}
          type="button"
          data-setting
          aria-pressed={on}
          onClick={() => toggle(connectorId, item.id)}
          title={item.description}
          className="flex min-h-9 w-full items-center gap-2.5 rounded-md px-2 text-left outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset"
        >
          <StarIcon
            aria-hidden
            className={cn("size-4 shrink-0", on ? "fill-tg-star text-tg-star" : "text-muted-foreground")}
          />
          <span className="min-w-0 truncate">{item.name}</span>
        </button>
      )
    })
}
