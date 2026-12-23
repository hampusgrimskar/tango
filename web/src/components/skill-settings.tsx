import { useEffect, useState } from "react"
import { FolderPlusIcon, LockIcon, Trash2Icon } from "lucide-react"

import { AgentIcon } from "@/components/agent-icon"
import { useFolderPicker } from "@/components/folder-picker"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import type { ConnectorInfo, Skill, SkillList, SkillRequest, SkillState } from "@/lib/agent"
import { cn } from "@/lib/utils"

/** The tooltip of a connector's switch. */
function hint(skill: Skill, connector: ConnectorInfo, state: SkillState) {
  switch (state.state) {
    case "on":
      return `On for ${connector.name}`
    case "own":
      return `Locked: ${connector.name} has it from its own folder.${skill.inLibrary ? "" : " Move it to the library to switch it."}`
    case "via":
      return `Locked: ${connector.name} also reads ${state.folder}, which has it.`
    default:
      return skill.inLibrary ? `Off for ${connector.name}` : `Not in ${connector.name}. Move it to the library to switch it on.`
  }
}

/**
 * The Skills tab: the library's skills and those the agents have in their own folders, with a
 * switch per agent, and adding a skill folder to the library.
 */
export function SkillSettings({
  connectors,
  list,
  onRequest,
}: {
  connectors: ConnectorInfo[]
  /** Null while it loads. */
  list: SkillList | null
  onRequest: (request: SkillRequest) => void
}) {
  /** The skill whose move or removal waits for a second click. */
  const [asking, setAsking] = useState<{ name: string; type: "adopt_skill" | "delete_skill" } | null>(null)
  const folders = useFolderPicker({
    title: "Add a skill",
    description: "A folder with a SKILL.md. It is copied into Tango's library.",
    action: "Add this skill",
  })
  useEffect(() => {
    onRequest({ type: "get_skills" })
  }, [onRequest])

  return (
    <div className="flex flex-col gap-3">
      <p className="text-muted-foreground">
        Switch a skill on per agent. It links the skill into the agent's own skills folder, so it also applies in the
        terminal. Skills of a project's repositories load by themselves and are not listed here.
      </p>
      <div>
        <Button variant="outline" size="sm" onClick={() => folders.pick("~", (path) => onRequest({ type: "import_skill", path }))}>
          <FolderPlusIcon />
          Add skill folder…
        </Button>
        {folders.dialog}
      </div>
      {list?.error && (
        <p role="alert" className="text-xs text-destructive">
          {list.error}
        </p>
      )}
      {!list ? (
        <p className="text-xs text-muted-foreground">Loading skills…</p>
      ) : list.skills.length === 0 ? (
        <p className="text-xs text-muted-foreground">No skills yet.</p>
      ) : (
        <ul aria-label="Skills" className="flex flex-col divide-y">
          {list.skills.map((skill) => {
            const owner = connectors.find((c) => skill.connectors[c.id]?.state === "own")
            const confirming = asking?.name === skill.name ? asking.type : null
            return (
              <li key={skill.name} className="flex flex-col gap-1.5 py-2">
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium" title={skill.file}>
                      {skill.name}
                    </div>
                    <div className="line-clamp-2 text-xs text-muted-foreground">{skill.description}</div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {connectors.map((connector) => {
                      const state = skill.connectors[connector.id]
                      if (!state) return null
                      const on = state.state !== "off"
                      const fixed = !skill.inLibrary || state.state === "own" || state.state === "via"
                      const text = hint(skill, connector, state)
                      const locked = state.state === "own" || state.state === "via"
                      return (
                        <Tooltip key={connector.id}>
                          <TooltipTrigger
                            delay={300}
                            render={
                              <button
                                type="button"
                                role="switch"
                                aria-checked={on}
                                aria-label={`${skill.name} for ${connector.name}`}
                                aria-description={text}
                                // Not `disabled`: that would hide the tooltip with the reason.
                                aria-disabled={fixed || undefined}
                                onClick={() => {
                                  if (!fixed) onRequest({ type: "set_skill", name: skill.name, connectorId: connector.id, enabled: !on })
                                }}
                                className={cn(
                                  "relative flex size-7 items-center justify-center rounded-md border outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                                  !on && "border-transparent opacity-40 grayscale",
                                  on && (locked ? "border-transparent bg-muted" : "border-tg-accent bg-tg-row-active"),
                                  fixed ? "cursor-default" : "hover:opacity-100"
                                )}
                              />
                            }
                          >
                            <AgentIcon connectorId={connector.id} className="size-4" />
                            {locked && (
                              <span className="absolute -right-1 -bottom-1 flex size-3.5 items-center justify-center rounded-full border bg-popover text-muted-foreground">
                                <LockIcon className="size-2.5" aria-hidden />
                              </span>
                            )}
                          </TooltipTrigger>
                          <TooltipContent side="top">{text}</TooltipContent>
                        </Tooltip>
                      )
                    })}
                    {skill.inLibrary ? (
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`Delete ${skill.name}`}
                        title="Delete from the library"
                        onClick={() => setAsking({ name: skill.name, type: "delete_skill" })}
                      >
                        <Trash2Icon />
                      </Button>
                    ) : (
                      // Keeps the switches in one column.
                      <span className="size-7" aria-hidden />
                    )}
                  </div>
                </div>
                {confirming ? (
                  <div className="flex items-center gap-2 text-xs">
                    <span className="min-w-0 flex-1">
                      {confirming === "delete_skill"
                        ? "Delete it from the library and switch it off everywhere? A folder goes to the trash."
                        : "Move it into Tango's library? A link takes its place."}
                    </span>
                    <Button variant="ghost" size="xs" onClick={() => setAsking(null)}>
                      Cancel
                    </Button>
                    <Button
                      variant="outline"
                      size="xs"
                      onClick={() => {
                        if (confirming === "delete_skill") onRequest({ type: "delete_skill", name: skill.name })
                        else if (owner) onRequest({ type: "adopt_skill", name: skill.name, connectorId: owner.id })
                        setAsking(null)
                      }}
                    >
                      {confirming === "delete_skill" ? "Delete" : "Move"}
                    </Button>
                  </div>
                ) : (
                  !skill.inLibrary &&
                  owner && (
                    <div>
                      <Button variant="link" size="xs" className="h-auto px-0" onClick={() => setAsking({ name: skill.name, type: "adopt_skill" })}>
                        Move to library
                      </Button>
                    </div>
                  )
                )}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
