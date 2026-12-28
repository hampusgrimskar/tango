import { XIcon } from "lucide-react"

import { SettingRow, SettingsGroup, SettingsPage } from "@/components/settings-parts"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import type { ConnectorInfo } from "@/lib/agent"
import { AUTO_KINDS, type AutoApproveRules, type AutoKindId } from "@/lib/auto-approve"

interface AutoApproveSettingsProps {
  rules: AutoApproveRules
  connectors: ConnectorInfo[]
  onChange: (rules: AutoApproveRules) => void
  subtitle?: string
}

/** The Permissions page: the tool kinds and, per connector, the MCP servers approved without asking. */
export function AutoApproveSettings({ rules, connectors, onChange, subtitle }: AutoApproveSettingsProps) {
  const toggleKind = (id: AutoKindId, checked: boolean) =>
    onChange({
      ...rules,
      kinds: checked ? [...rules.kinds.filter((k) => k !== id), id] : rules.kinds.filter((k) => k !== id),
    })
  const removeServer = (connectorId: string, server: string) => {
    const { [connectorId]: servers = [], ...others } = rules.mcp
    const left = servers.filter((s) => s !== server)
    onChange({ ...rules, mcp: left.length > 0 ? { ...others, [connectorId]: left } : others })
  }

  // Connectors that have approved servers; one that is gone still shows under its id.
  const servers = Object.entries(rules.mcp).flatMap(([connectorId, names]) =>
    names.map((server) => ({ connectorId, server }))
  )

  return (
    <SettingsPage title="Permissions" subtitle={subtitle}>
      <SettingsGroup
        title="Allow without asking"
        info="Tango answers these requests with “allow once”, for all connectors. Requests without that answer still ask you."
      >
        {AUTO_KINDS.map((kind) => (
          <SettingRow
            key={kind.id}
            name={kind.name}
            info={"description" in kind ? kind.description : undefined}
            keywords="auto-approve allow without asking"
          >
            <Switch
              aria-label={kind.name}
              checked={rules.kinds.includes(kind.id)}
              onCheckedChange={(checked) => toggleKind(kind.id, checked)}
            />
          </SettingRow>
        ))}
      </SettingsGroup>
      <SettingsGroup
        title="MCP servers"
        info="Choose “Auto-approve” on a request of an MCP tool to allow all tools of its server for that connector. Only Claude Code names the server."
      >
        {servers.length === 0 ? (
          <SettingRow name="None approved" keywords="mcp servers" />
        ) : (
          servers.map(({ connectorId, server }) => (
            <SettingRow key={`${connectorId}/${server}`} name={server} keywords="mcp servers auto-approve">
              <span className="shrink-0 text-xs text-muted-foreground">
                {connectors.find((c) => c.id === connectorId)?.name ?? connectorId}
              </span>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={`Stop approving ${server} automatically`}
                title="Remove"
                onClick={() => removeServer(connectorId, server)}
              >
                <XIcon />
              </Button>
            </SettingRow>
          ))
        )}
      </SettingsGroup>
    </SettingsPage>
  )
}
