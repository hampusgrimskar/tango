import { AgentIcon } from "@/components/agent-icon"
import { LogoMark } from "@/components/logo"
import { Button } from "@/components/ui/button"
import type { ConnectorInfo } from "@/lib/agent"

interface NewSessionProps {
  connectors: ConnectorInfo[]
  selectedId: string | null
  /** Why a connector could not start, by id. */
  startErrors: Record<string, string>
  disabled: boolean
  onSelect: (id: string) => void
  /** The project picker, below the heading. */
  projectPicker: React.ReactNode
}

/**
 * Shown above the prompt box in an empty conversation: the question and the project. The agent
 * and model are chosen in the prompt box; only when the agent cannot start are the agents listed
 * here, to try again or to take another one.
 */
export function NewSession({ connectors, selectedId, startErrors, disabled, onSelect, projectPicker }: NewSessionProps) {
  const error = selectedId ? startErrors[selectedId] : undefined
  return (
    <div className="flex flex-col items-center gap-5 text-center">
      <LogoMark className="size-10" />
      <h1 className="text-2xl font-semibold tracking-tight">What should we work on?</h1>
      {projectPicker}
      {error && (
        <div role="alert" className="flex max-w-md flex-col items-center gap-2">
          <p className="text-sm text-destructive">{error}</p>
          <div className="flex flex-wrap justify-center gap-2">
            {connectors.map((connector) => (
              <Button key={connector.id} variant="outline" size="sm" disabled={disabled} onClick={() => onSelect(connector.id)}>
                <AgentIcon connectorId={connector.id} className="size-4" />
                {connector.id === selectedId ? `Try ${connector.name} again` : connector.name}
              </Button>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
