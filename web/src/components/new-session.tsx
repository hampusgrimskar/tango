import { GitBranchIcon } from "lucide-react"

import { AgentIcon } from "@/components/agent-icon"
import { LogoMark } from "@/components/logo"
import { Button } from "@/components/ui/button"
import type { ConnectorInfo } from "@/lib/agent"
import { cn } from "@/lib/utils"

interface NewSessionProps {
  connectors: ConnectorInfo[]
  selectedId: string | null
  /** Why a connector could not start, by id. */
  startErrors: Record<string, string>
  disabled: boolean
  onSelect: (id: string) => void
  /** The project picker, below the heading. */
  projectPicker: React.ReactNode
  /** The session starts in new git worktrees of the project's repositories. */
  worktree: boolean
  onWorktree: (enabled: boolean) => void
}

/**
 * Shown above the prompt box in an empty conversation: the question and the project. The agent
 * and model are chosen in the prompt box; only when the agent cannot start are the agents listed
 * here, to try again or to take another one.
 */
export function NewSession({ connectors, selectedId, startErrors, disabled, onSelect, projectPicker, worktree, onWorktree }: NewSessionProps) {
  const error = selectedId ? startErrors[selectedId] : undefined
  return (
    <div className="flex flex-col items-center gap-5 text-center">
      <LogoMark className="size-10" />
      <h1 className="text-2xl font-semibold tracking-tight">What should we work on?</h1>
      <div className="flex max-w-full flex-wrap items-center justify-center gap-2">
        {projectPicker}
        <Button
          variant={worktree ? "secondary" : "ghost"}
          size="sm"
          aria-pressed={worktree}
          disabled={disabled}
          title="Work on a new branch in new git worktrees of the project's repositories, apart from other sessions"
          onClick={() => onWorktree(!worktree)}
          className={cn(
            // A toggle: it does not sink when pressed, like the other buttons do.
            "font-normal active:not-aria-[haspopup]:translate-y-0",
            worktree ? "text-tg-accent-text" : "text-muted-foreground"
          )}
        >
          <GitBranchIcon aria-hidden />
          New worktree
        </Button>
      </div>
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
