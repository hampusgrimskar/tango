import { createContext } from "react"

/**
 * The rules for answering an agent's permission requests without asking (the server answers with
 * the agent's "allow once", see server/src/auto-approve.ts). They are kept with the
 * profiles, once for all of them (lib/profiles.ts).
 */

/** The groups of tool kinds the user can approve. */
export const AUTO_KINDS = [
  { id: "read", name: "Read and search" },
  { id: "edit", name: "Edit files", description: "Also deleting and moving them." },
  { id: "execute", name: "Run commands" },
  { id: "fetch", name: "Fetch from the web" },
  {
    id: "other",
    name: "Other tools",
    description:
      "Tools of no other kind. Kiro's MCP tools may be among them, because Kiro does not name their server.",
  },
] as const

export type AutoKindId = (typeof AUTO_KINDS)[number]["id"]

export interface AutoApproveRules {
  kinds: AutoKindId[]
  /** MCP servers approved for each agent (by connector id): one agent's servers are not another's. */
  mcp: Record<string, string[]>
}

export const NO_RULES: AutoApproveRules = { kinds: [], mcp: {} }

/** Shown as the answer of a request Tango approved by its rules (the server sends `auto`). */
export const AUTO_ANSWER = "automatic"

/** What a request card needs to offer "auto-approve this MCP server" for the agent it belongs to. */
export interface AutoApproveContextValue {
  connectorId: string | null
  isApproved: (server: string) => boolean
  approve: (server: string) => void
}

export const AutoApproveContext = createContext<AutoApproveContextValue>({
  connectorId: null,
  isApproved: () => false,
  approve: () => {},
})
