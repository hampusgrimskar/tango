import { Fragment, useState } from "react"
import {
  BotIcon,
  BoxIcon,
  CpuAiIcon,
  KeyboardIcon,
  NetworkIcon,
  PaletteIcon,
  PlugIcon,
  SettingsIcon,
  ShieldCheckIcon,
  SlidersHorizontalIcon,
} from "lucide-react"

import { AutoApproveSettings } from "@/components/auto-approve-settings"
import { ChoiceSelect } from "@/components/choice-select"
import { FavouriteSettings } from "@/components/favourite-settings"
import { useFolderPicker } from "@/components/folder-picker"
import { KeybindSettings } from "@/components/keybind-settings"
import { ModelProfileSettings } from "@/components/model-profile-settings"
import { FILLED_FIELD, SettingRow, SettingsGroup, SettingsPage } from "@/components/settings-parts"
import { ProfilePicker } from "@/components/profile-picker"
import { profileSubtitle, ProfilesError } from "@/components/profile-parts"
import { SkillSettings } from "@/components/skill-settings"
import { SubsessionRules } from "@/components/subsession-rules"
import { useTheme, type Theme } from "@/components/theme-provider"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import type { Choice, ChoiceList, ConnectorInfo, ListRefresh, Project, SkillList, SkillRequest } from "@/lib/agent"
import { NO_RULES } from "@/lib/auto-approve"
import type { NotificationSetting } from "@/lib/notifications"
import { setAutoApprove, useProfiles } from "@/lib/profiles"
import { CODE_SIZES, DEFAULT_PROJECTS_FOLDER, setSetting, useSetting } from "@/lib/settings"
import { findsPage, SettingsSearch } from "@/lib/settings-search"
import { EXTRA_THEMES } from "@/lib/themes"
import { cn } from "@/lib/utils"

/** The pages in the sidebar, by group. A new page is a line here and one in `renderPage`. */
const GROUPS = [
  {
    name: "App",
    tabs: [
      { id: "general", name: "General", icon: SlidersHorizontalIcon },
      { id: "appearance", name: "Appearance", icon: PaletteIcon },
      { id: "keybinds", name: "Keybinds", icon: KeyboardIcon },
    ],
  },
  {
    name: "Shared",
    note: "Used by all profiles",
    tabs: [{ id: "skills", name: "Skills", icon: BoxIcon }],
  },
  {
    name: "Agents",
    // The profile picker sits above this group: its pages edit the selected profile.
    forProfile: true,
    tabs: [
      { id: "connectors", name: "Connectors", icon: PlugIcon, words: "Model profiles Default model" },
      { id: "models", name: "Models", icon: CpuAiIcon },
      { id: "agents", name: "Agents", icon: BotIcon },
      { id: "permissions", name: "Permissions", icon: ShieldCheckIcon },
      { id: "orchestration", name: "Orchestration", icon: NetworkIcon, words: "Subsession rules Tasks Subsessions" },
    ],
  },
] as const

/** `words`: what the search finds a page by too, beside its name. */
const TABS = GROUPS.flatMap((group) => group.tabs.map((tab) => ({ words: "", ...tab })))

/** In a narrow window the pages are a row that scrolls: the open one is shown whole. */
const intoView = (button: HTMLElement | null) => button?.scrollIntoView({ block: "nearest", inline: "nearest" })

export type SettingsTab = (typeof TABS)[number]["id"]
/** The settings pages, for the search box (Cmd+K). */
export const SETTINGS_TABS = TABS

interface AppSettingsProps {
  /** The dialog is controlled: the search opens it at a tab too. */
  open: boolean
  onOpenChange: (open: boolean) => void
  tab: SettingsTab
  onTabChange: (tab: SettingsTab) => void
  connectors: ConnectorInfo[]
  projects: Project[]
  /** The profile of the project on screen: the one its page opens with. */
  profileId: string | undefined
  /** The profile was picked in the settings (null: back to that of the project on screen). */
  onProfileChange: (id: string | null) => void
  notifications: NotificationSetting
  /** Interactive replies: buttons, fields and the title. */
  choices: boolean
  onChoicesChange: (enabled: boolean) => void
  /** Each agent's model list and global agent configs, as it last reported them. */
  models: Record<string, ChoiceList>
  agents: Record<string, ChoiceList>
  listRefresh: Record<string, ListRefresh>
  /** Asks an agent for both lists again. */
  onRefreshLists: (connectorId: string) => void
  skills: SkillList | null
  /** Effort levels by "connector\nmodel", once asked for. */
  efforts: Record<string, Choice[]>
  onRequestEfforts: (connectorId: string, model: string) => void
  onSkillRequest: (request: SkillRequest) => void
}

/**
 * The app's own settings, for all conversations and connectors: a sidebar with the pages and a
 * search through all of them. A cogwheel at the bottom of the sessions pane opens them.
 */
export function AppSettings(props: AppSettingsProps) {
  const { open, onOpenChange, tab, onTabChange } = props
  const [search, setSearch] = useState("")
  const profileState = useProfiles()
  const { error: profilesError } = profileState
  /** The profile that the pages of the Agents group edit. */
  const selected = profileState.profiles.find((p) => p.id === props.profileId) ?? profileState.profiles[0]
  const subtitle = selected ? profileSubtitle(profileState, props.projects, selected) : undefined
  const query = search.trim().toLowerCase()
  const found = TABS.filter((page) => findsPage(page.name, query) || findsPage(page.words, query))
  const setOpen = (next: boolean) => {
    if (next) setSearch("")
    onOpenChange(next)
  }

  const renderPage = (id: SettingsTab) => {
    switch (id) {
      case "general":
        return (
          <GeneralSettings
            notifications={props.notifications}
            choices={props.choices}
            onChoicesChange={props.onChoicesChange}
          />
        )
      case "appearance":
        return <AppearanceSettings />
      case "keybinds":
        return <KeybindSettings />
      case "models":
        return (
          <FavouriteSettings
            kind="favouriteModels"
            connectors={props.connectors}
            lists={props.models}
            listRefresh={props.listRefresh}
            onRefresh={props.onRefreshLists}
            profileId={selected?.id}
            subtitle={subtitle}
          />
        )
      case "agents":
        return (
          <FavouriteSettings
            kind="favouriteAgents"
            // Only connectors that have agent configs.
            connectors={props.connectors.filter((c) => c.agentOption)}
            lists={props.agents}
            listRefresh={props.listRefresh}
            onRefresh={props.onRefreshLists}
            profileId={selected?.id}
            subtitle={subtitle}
          />
        )
      case "skills":
        return <SkillSettings connectors={props.connectors} list={props.skills} onRequest={props.onSkillRequest} />
      case "connectors":
        return <ModelProfileSettings {...props} profile={selected} subtitle={subtitle} />
      case "orchestration":
        return <SubsessionRules {...props} profile={selected} subtitle={subtitle} />
      case "permissions":
        if (profilesError) return <ProfilesError title="Permissions" error={profilesError} />
        return (
          <AutoApproveSettings
            rules={selected?.autoApprove ?? NO_RULES}
            connectors={props.connectors}
            subtitle={subtitle}
            onChange={(rules) => selected && void setAutoApprove(selected.id, rules)}
          />
        )
    }
  }

  return (
    <>
      <Button
        variant="ghost"
        size="icon-sm"
        className="group hover:bg-sidebar-accent plain:text-muted-foreground plain:hover:text-foreground"
        aria-label="Settings"
        title="Settings"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <SettingsIcon className="transition-transform duration-500 ease-out group-hover:rotate-90 motion-reduce:transition-none" />
      </Button>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        // It opens with the profile of the project again.
        onOpenChangeComplete={(isOpen) => !isOpen && props.onProfileChange(null)}
      >
        <DialogContent className="flex h-[min(600px,85vh)] flex-col gap-0 overflow-hidden p-0 sm:max-w-3xl sm:flex-row">
          <DialogTitle className="sr-only">Settings</DialogTitle>
          <div className="flex shrink-0 flex-col gap-2 border-b p-3 sm:w-48 sm:border-r sm:border-b-0">
            <Input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              onKeyDown={(event) => {
                // Esc clears the search first, then closes the dialog.
                if (event.key !== "Escape" || !search) return
                event.stopPropagation()
                setSearch("")
              }}
              placeholder="Search settings"
              aria-label="Search settings"
              className={cn(FILLED_FIELD, "max-sm:w-[calc(100%-2rem)]")}
            />
            <nav aria-label="Settings" className="flex min-h-0 gap-1 overflow-auto sm:flex-1 sm:flex-col sm:gap-3">
              {GROUPS.map((group) => (
                <Fragment key={group.name}>
                {"forProfile" in group && (
                  <div className="shrink-0 sm:w-full">
                    <ProfilePicker selected={selected} projects={props.projects} onPick={props.onProfileChange} />
                  </div>
                )}
                <div role="group" aria-label={group.name} className="flex gap-1 sm:flex-col sm:gap-0.5">
                  <div aria-hidden className="px-2 py-1 text-xs text-muted-foreground max-sm:hidden">
                    {group.name}
                    {"note" in group && <span className="block">{group.note}</span>}
                  </div>
                  {group.tabs.map(({ id, name, icon: Icon }) => {
                    const current = !query && tab === id
                    return (
                      <button
                        key={id}
                        ref={current ? intoView : undefined}
                        type="button"
                        aria-current={current ? "page" : undefined}
                        onClick={() => {
                          setSearch("")
                          onTabChange(id)
                        }}
                        className={cn(
                          "flex shrink-0 items-center gap-2 rounded-md px-2 py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset",
                          current ? "bg-muted font-medium" : "text-muted-foreground hover:text-foreground"
                        )}
                      >
                        <Icon className="size-4 shrink-0" aria-hidden />
                        {name}
                      </button>
                    )
                  })}
                </div>
                </Fragment>
              ))}
            </nav>
          </div>
          {/* The key starts each page at its top. The margins keep the scrollbar out of the round corners. */}
          <div key={query ? "search" : tab} className="group/results my-3 mr-1 min-h-0 min-w-0 flex-1 overflow-y-auto pr-3 pl-4">
            {query ? (
              <div className="flex flex-col gap-6">
                {/* The pages found by their name first. */}
                {[...found, ...TABS.filter((page) => !found.includes(page))].map((page) => (
                  <SettingsSearch key={page.id} value={{ query, all: found.includes(page) }}>
                    {renderPage(page.id)}
                  </SettingsSearch>
                ))}
                <p className="text-muted-foreground group-has-data-setting/results:hidden">No settings found.</p>
              </div>
            ) : (
              renderPage(tab)
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}

const THEMES = [
  { id: "system", name: "System" },
  { id: "light", name: "Light" },
  { id: "dark", name: "Dark" },
  { id: "rounded-dark", name: "Rounded Dark" },
  { id: "rounded-light", name: "Rounded Light" },
  { id: "darcula", name: "Darcula" },
  { id: "rounded-darcula", name: "Rounded Darcula" },
  ...EXTRA_THEMES.map(({ id, name }) => ({ id, name })),
]

function AppearanceSettings() {
  const { theme, setTheme } = useTheme()
  const codeSize = useSetting("codeSize") ?? 12
  return (
    <SettingsPage title="Appearance">
      <SettingsGroup>
        <SettingRow name="Theme" info="System follows your computer: Rounded Light or Rounded Dark.">
          <ChoiceSelect
            label="Theme"
            choices={THEMES}
            value={theme}
            placeholder="System"
            readOnly={false}
            onChange={(value) => setTheme(value as Theme)}
            className={cn(FILLED_FIELD, "w-44 max-w-none shrink-0 justify-between")}
          />
        </SettingRow>
        <SettingRow name="Code font size" info="In diffs and in the code blocks of replies. The default is 12 px.">
          <ChoiceSelect
            label="Code font size"
            choices={CODE_SIZES.map((size) => ({ id: String(size), name: `${size} px` }))}
            value={String(codeSize)}
            placeholder="12 px"
            readOnly={false}
            onChange={(value) => setSetting("codeSize", Number(value))}
            className={cn(FILLED_FIELD, "w-44 max-w-none shrink-0 justify-between")}
          />
        </SettingRow>
      </SettingsGroup>
    </SettingsPage>
  )
}

function GeneralSettings({
  notifications,
  choices,
  onChoicesChange,
}: Pick<AppSettingsProps, "notifications" | "choices" | "onChoicesChange">) {
  const projectsFolder = useSetting("projectsFolder") ?? DEFAULT_PROJECTS_FOLDER
  const folders = useFolderPicker({
    title: "Projects folder",
    description: "New empty projects get a folder of their own in this folder.",
    action: "Use this folder",
  })
  const problem = !notifications.supported
    ? "This browser cannot show notifications."
    : notifications.blocked
      ? "Blocked in the browser's site settings."
      : null
  return (
    <SettingsPage title="General">
      <SettingsGroup>
        <SettingRow
          name="Notifications"
          info="When a reply is done or needs your answer while the window is not in front."
          note={problem && <p className="text-xs text-muted-foreground">{problem}</p>}
        >
          <Switch
            aria-label="Notifications"
            checked={notifications.enabled}
            // Only the browser's settings can lift a block.
            disabled={problem !== null}
            onCheckedChange={(on) => (on ? void notifications.enable() : notifications.disable())}
          />
        </SettingRow>
        <SettingRow
          name="Interactive replies"
          info="Tango tells the agent, with every message, how to ask you to choose between options or type a value, offer quick replies and name the conversation, so they show as buttons and fields."
          keywords="buttons choices quick replies title"
        >
          <Switch aria-label="Interactive replies" checked={choices} onCheckedChange={onChoicesChange} />
        </SettingRow>
        <SettingRow
          name="Projects folder"
          info="New empty projects get their folder here. A project made from an existing folder stays there."
          note={
            <p className="truncate font-mono text-xs text-muted-foreground" title={projectsFolder}>
              {projectsFolder}
            </p>
          }
        >
          {projectsFolder !== DEFAULT_PROJECTS_FOLDER && (
            <Button
              variant="ghost"
              size="sm"
              title={`Back to ${DEFAULT_PROJECTS_FOLDER}`}
              onClick={() => setSetting("projectsFolder", DEFAULT_PROJECTS_FOLDER)}
            >
              Reset
            </Button>
          )}
          <Button
            variant="secondary"
            size="sm"
            // The folder may not exist yet (it is made with the first project): start at home then.
            onClick={() => folders.pick("~", (path) => setSetting("projectsFolder", path))}
          >
            Change…
          </Button>
        </SettingRow>
      </SettingsGroup>
      {folders.dialog}
    </SettingsPage>
  )
}
