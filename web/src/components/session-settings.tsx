import { useState } from "react"
import { Settings2Icon } from "lucide-react"

import { ChoiceSelect } from "@/components/choice-select"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { InputGroupButton } from "@/components/ui/input-group"
import { QuotaDetails, UsageDetails } from "@/components/usage-details"
import type { QuotaPool } from "@/lib/quota"
import { describeOption, type ConfigOption, type Usage } from "@/lib/agent"

/** Settings with more values than this get a search field. */
const SEARCH_FROM = 8

interface SessionSettingsProps {
  /** Dialog title, e.g. "Claude Code settings". */
  title: string
  /** The settings not shown in the prompt bar; none hides the button. */
  options: ConfigOption[]
  /** Values cannot be changed (session starting, reply running, ...). */
  locked: boolean
  onOptionChange: (optionId: string, value: string) => void
  /** The context use, shown above the settings. */
  usage: Usage | null
  /** Sends /compact; only when the agent has it and nothing runs. */
  onCompact?: () => void
  /** The plan's limits, below the context window. */
  quota: QuotaPool[]
  /** Whether the dialog is open, when the caller keeps that; else its own. */
  open?: boolean
  onOpenChange?: (open: boolean) => void
}

/**
 * Sliders button for the prompt bar that opens the agent's other settings (Mode, Fast mode,
 * Agent, ...). A change applies at once to the current conversation.
 */
export function SessionSettings({
  title,
  options,
  locked,
  onOptionChange,
  usage,
  onCompact,
  quota,
  open: openProp,
  onOpenChange,
}: SessionSettingsProps) {
  const [ownOpen, setOwnOpen] = useState(false)
  const open = openProp ?? ownOpen
  const setOpen = (next: boolean) => {
    setOwnOpen(next)
    onOpenChange?.(next)
  }
  if (options.length === 0) return null

  const hasQuota = quota.some((pool) => pool.meters.length > 0)

  // The tooltip tells the current values without opening the dialog.
  const summary = options.map(describeOption).filter(Boolean).join(" · ")

  return (
    <>
      <InputGroupButton
        type="button"
        size="icon-xs"
        aria-label="Settings"
        aria-haspopup="dialog"
        title={summary ? `Settings: ${summary}` : "Settings"}
        onClick={() => setOpen(true)}
      >
        {/* Sliders: this conversation's settings (the app's own are behind the sidebar's cogwheel). */}
        <Settings2Icon />
      </InputGroupButton>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>Apply to this conversation.</DialogDescription>
          </DialogHeader>
          {usage && (
            <>
              <UsageDetails
                usage={usage}
                onCompact={
                  onCompact &&
                  (() => {
                    onCompact()
                    setOpen(false)
                  })
                }
              />
              {(hasQuota || options.length > 0) && <hr className="border-border" />}
            </>
          )}
          {hasQuota && (
            <>
              <QuotaDetails pools={quota} />
              {options.length > 0 && <hr className="border-border" />}
            </>
          )}
          <div className="flex flex-col gap-4">
            {options.map((option) => (
              <div key={option.id} className="flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <div className="font-medium">{option.name}</div>
                  {option.description && (
                    <div className="text-muted-foreground text-xs">{option.description}</div>
                  )}
                </div>
                <ChoiceSelect
                  label={option.name}
                  choices={option.choices}
                  value={option.currentId}
                  placeholder="Default"
                  readOnly={locked}
                  onChange={(value) => onOptionChange(option.id, value)}
                  // Long lists (e.g. many agents) get a search field.
                  searchable={option.choices.length > SEARCH_FROM}
                  className="w-44 max-w-none shrink-0 justify-between"
                />
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}
