import { useState } from "react"

import { AgentIcon } from "@/components/agent-icon"
import { ModelPicker, useModelLists, type ModelLists } from "@/components/model-picker"
import { ProfilesError } from "@/components/profile-parts"
import { FILLED_FIELD, SettingRow, SettingsGroup, SettingsPage } from "@/components/settings-parts"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Switch } from "@/components/ui/switch"
import type { ConnectorInfo } from "@/lib/agent"
import {
  blocksText,
  changeProfile,
  useProfiles,
  type Profile,
  type ProfileQuestion,
} from "@/lib/profiles"
import { useSettingMatch } from "@/lib/settings-search"

interface Props extends ModelLists {
  connectors: ConnectorInfo[]
}

/** A question before a change that loses something. */
interface Question {
  title: string
  text: string
  /** The sessions it blocks. */
  blocks?: string | null
  action: string
  destructive?: boolean
  run: () => void
}

/** The server's question before a change of this profile. */
function inWords({ sessions, connectors: ids }: ProfileQuestion, profile: Profile, connectors: ConnectorInfo[]) {
  const lost = connectors.filter((c) => ids.includes(c.id)).map((c) => c.name).join(", ")
  return {
    title: `Turn off ${lost}?`,
    text: `Projects with ${profile.name} can no longer use it.`,
    blocks: blocksText(sessions, ids, connectors),
    action: "Turn off",
    destructive: true,
  }
}

/** The selected profile's connectors and its default model. */
export function ModelProfileSettings({
  profile,
  subtitle,
  connectors,
  ...lists
}: Props & { profile: Profile | undefined; subtitle: string | undefined }) {
  const state = useProfiles()
  const matches = useSettingMatch()
  const [question, setQuestion] = useState<Question | null>(null)
  // The search finds the page as a whole: a model says nothing without its profile.
  const words = ["Connectors", "Model profiles", ...connectors.map((c) => c.name), "Default model", "New sessions"].join(" ")
  const shown = profile !== undefined && matches(words)
  const allowed = shown ? connectors.filter((c) => profile.connectors.includes(c.id)) : []
  useModelLists(allowed.map((c) => c.id), lists)
  if (state.error) return <ProfilesError title="Connectors" error={state.error} />
  if (!shown) return null

  /** Makes a change; asks first when the server wants to know (it blocks sessions, for example). */
  const make = async (send: (confirmed?: boolean) => Promise<ProfileQuestion | null>) => {
    const asked = await send()
    if (asked) setQuestion({ ...inWords(asked, profile, connectors), run: () => void send(true) })
  }

  return (
    <SettingsPage title="Connectors" subtitle={subtitle}>
      <SettingsGroup>
        {connectors.map((c) => {
          const on = profile.connectors.includes(c.id)
          const last = on && profile.connectors.length === 1
          return (
            <SettingRow
              key={c.id}
              name={c.name}
              icon={<AgentIcon connectorId={c.id} className="size-4 shrink-0" />}
              info={last ? "At least one connector stays on." : undefined}
              keywords={words}
            >
              <Switch
                aria-label={c.name}
                checked={on}
                disabled={last}
                onCheckedChange={(next) => void make((confirmed) => changeProfile(profile.id, { connectors: { [c.id]: next } }, confirmed))}
              />
            </SettingRow>
          )
        })}
      </SettingsGroup>
      <SettingsGroup>
        <SettingRow name="Default model" info="For new sessions, and for tasks without a model of their own." keywords={words}>
          <div className="w-52 min-w-0">
            <ModelPicker
              models={lists.models}
              listRefresh={lists.listRefresh}
              efforts={lists.efforts}
              onRequestEfforts={lists.onRequestEfforts}
              connectors={allowed}
              label={`new sessions in ${profile.name}`}
              value={profile.standard}
              onChange={(next) => next && void changeProfile(profile.id, { standard: next })}
              className={FILLED_FIELD}
            />
          </div>
        </SettingRow>
      </SettingsGroup>
      <Ask question={question} onClose={() => setQuestion(null)} />
    </SettingsPage>
  )
}

function Ask({ question, onClose }: { question: Question | null; onClose: () => void }) {
  // Keeps its words while it fades out.
  const [shown, setShown] = useState(question)
  if (question && question !== shown) setShown(question)
  return (
    <Dialog open={question !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{shown?.title}</DialogTitle>
          <DialogDescription>
            {shown?.text}
            {shown?.blocks && <span className="mt-1 block text-tg-diff-del">{shown.blocks}</span>}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant={shown?.destructive ? "destructive" : "default"}
            onClick={() => {
              shown?.run()
              onClose()
            }}
          >
            {shown?.action}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
