import { useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react"
import { ArrowUpIcon, ImagePlusIcon, SquareIcon, XIcon } from "lucide-react"

import { SuggestionMenu, type Suggestion } from "@/components/command-menu"
import { AgentSelect } from "@/components/agent-select"
import { ModelSelect } from "@/components/model-select"
import type { QuotaPool } from "@/lib/quota"
import { SessionSettings } from "@/components/session-settings"
import { ContextStatus } from "@/components/status-bar"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupTextarea,
} from "@/components/ui/input-group"
import {
  isMainOption,
  type ChoiceList,
  type Command,
  type ConfigOption,
  type ConnectorInfo,
  type Image,
  type QueuedMessage,
  type Usage,
} from "@/lib/agent"
import type { TabFold } from "@/lib/fold-tabs"
import { cn } from "@/lib/utils"
import { IMAGE_TYPES, matchFiles, MAX_IMAGE_BYTES, MAX_IMAGES, readImage, useFiles } from "@/lib/attachments"

export interface Pickers {
  /** The profile of the project, for its starred models and agents. */
  profileId?: string
  /** The conversation's agent (chosen in the empty conversation); null if there is none. */
  connectorName: string | null
  /** Its connector id, for its favourite models and agents. */
  connectorId: string | null
  /** The id of its setting that picks an agent config, if it has one (Kiro "mode"). */
  agentOptionId?: string
  /** The session's settings, one picker each, in the agent's order; null while it starts. */
  options: ConfigOption[] | null
  onOptionChange: (optionId: string, value: string) => void
  /** The app's agents and their model lists; a starred model of another agent is listed in the model picker. */
  connectors: ConnectorInfo[]
  models: Record<string, ChoiceList>
  /** A model of another agent was picked: the conversation goes on with that agent. */
  onSwitchConnector: (connectorId: string, modelId: string) => void
  /** Pickers cannot be changed (session starting, reply running, ...). */
  locked: boolean
  /** The session's agent may not run: the model picker only offers the other agents, to go on with one. */
  blocked?: boolean
}

interface PromptInputProps {
  pickers: Pickers
  /** The agent's slash commands. */
  commands: Command[]
  /** How full the context window is: a ring beside Settings2; the details are under both. */
  usage: Usage | null
  /** Sends /compact (offered with the details); undefined when it cannot run. */
  onCompact?: () => void
  /** The plan's limits, under the cogwheel (the warning is in the row above the box). */
  quota: QuotaPool[]
  /** Whether the Settings2 dialog is open: its button opens it. */
  settingsOpen: boolean
  onSettingsOpenChange: (open: boolean) => void
  /** Messages waiting for the reply to end. */
  queue: QueuedMessage[]
  onRemoveQueued: (id: string) => void
  /** Queued messages that were not sent; `count` changes with each return. */
  returned: { items: QueuedMessage[]; count: number }
  /** The folder, for "@" completion. */
  cwd: string | null
  /** The agent takes images. */
  takesImages: boolean
  disabled: boolean
  /** A reply is running: there is a Stop button, and what is sent is queued. */
  running: boolean
  /** Stop was clicked and the agent has not ended the turn yet. */
  stopping: boolean
  onStop: () => void
  /** Returns false if the prompt could not be sent (the text is then kept). */
  onSubmit: (text: string, images: Image[]) => boolean
  behind?: ReactNode
  /** Folds the tabs in `behind`: they come back while the pointer or the focus is here. */
  fold: TabFold
}

/** Prompt box with the session's settings at the right, next to Send. */
export function PromptInput({
  pickers,
  commands,
  usage,
  onCompact,
  quota,
  settingsOpen,
  onSettingsOpenChange,
  queue,
  onRemoveQueued,
  returned,
  cwd,
  takesImages,
  disabled,
  running,
  stopping,
  onStop,
  onSubmit,
  behind,
  fold,
}: PromptInputProps) {
  const [text, setText] = useState("")
  const [images, setImages] = useState<Image[]>([])
  const [imageNote, setImageNote] = useState<string | null>(null)
  const textarea = useRef<HTMLTextAreaElement>(null)
  const filePicker = useRef<HTMLInputElement>(null)
  /** Files are dragged over the box. */
  const [dragging, setDragging] = useState(false)
  /** Where the cursor is, to complete an "@" there. */
  const [cursor, setCursor] = useState(0)

  /** Attaches pasted or dropped images; false if there was none among the files. */
  const attach = (list: FileList) => {
    const files = [...list].filter((f) => IMAGE_TYPES.includes(f.type))
    if (files.length === 0) return false
    const fitting = files.filter((f) => f.size <= MAX_IMAGE_BYTES)
    setImageNote(
      !takesImages
        ? "This agent does not take images."
        : fitting.length < files.length
          ? "Images over 5 MB are left out."
          : null
    )
    if (takesImages) {
      void Promise.all(fitting.map(readImage)).then((read) =>
        setImages((prev) => [...prev, ...read].slice(0, MAX_IMAGES))
      )
    }
    return true
  }

  // Messages given back go into the box, before what is typed there.
  const [seenReturns, setSeenReturns] = useState(returned.count)
  if (returned.count !== seenReturns) {
    setSeenReturns(returned.count)
    setText([...returned.items.map((i) => i.text), text].filter(Boolean).join("\n\n"))
    setImages([...returned.items.flatMap((i) => i.images), ...images].slice(0, MAX_IMAGES))
  }

  const canSend =
    !disabled &&
    pickers.connectorName !== null &&
    (text.trim().length > 0 || images.length > 0)

  const submit = (event?: FormEvent) => {
    event?.preventDefault()
    if (canSend && onSubmit(text.trim(), images)) {
      setText("")
      setImages([])
      setImageNote(null)
    }
  }

  // A "/" at the start lists the matching commands until the name is complete (a space).
  const [index, setIndex] = useState(0)
  const [dismissed, setDismissed] = useState<string | null>(null)
  const typed = /^\/(\S*)$/.exec(text)?.[1]?.toLowerCase()
  // An "@" word before the cursor lists the matching files.
  const mention = /(?:^|\s)@([^\s@]*)$/.exec(text.slice(0, cursor))?.[1]
  const files = useFiles(cwd, mention !== undefined)
  const fileSuggestions: Suggestion[] =
    mention === undefined || dismissed === text
      ? []
      : matchFiles(files, mention).map((file) => ({ value: file, label: file }))
  const commandSuggestions: Suggestion[] =
    typed === undefined || dismissed === text
      ? []
      : commands
          .filter((c) => c.name.toLowerCase().includes(typed))
          // Names that start with what was typed first.
          .sort((a, b) => Number(b.name.toLowerCase().startsWith(typed)) - Number(a.name.toLowerCase().startsWith(typed)))
          .map((c) => ({ value: c.name, label: `/${c.name}`, detail: c.description }))
  const suggestions = typed === undefined ? fileSuggestions : commandSuggestions
  const selected = Math.min(index, suggestions.length - 1)
  const pick = (item: Suggestion) => {
    setIndex(0)
    if (typed !== undefined) {
      setText(`/${item.value} `)
      setCursor(item.value.length + 2)
      return
    }
    const start = cursor - (mention?.length ?? 0)
    const at = start + item.value.length + 1
    setText(`${text.slice(0, start)}${item.value} ${text.slice(cursor)}`)
    setCursor(at)
    requestAnimationFrame(() => textarea.current?.setSelectionRange(at, at))
  }

  /** The keys of the open list; true if the key was one of them. */
  const menuKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (suggestions.length === 0) return false
    const move = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0
    if (move) setIndex((selected + move + suggestions.length) % suggestions.length)
    else if (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey)) pick(suggestions[selected])
    else if (event.key === "Escape") setDismissed(text)
    else return false
    event.preventDefault()
    return true
  }

  // Enter sends, Shift+Enter adds a new line.
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (menuKey(event)) return
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing
    )
      submit(event)
  }

  const { options, locked, connectorName } = pickers
  const modelOption = options?.find((o) => o.category === "model") ?? null
  const effortOption = options?.find((o) => o.category === "thought_level") ?? null
  // The agent config has its own picker; Claude Code sends its Agent setting with custom agents only.
  const agentOption = (pickers.agentOptionId && options?.find((o) => o.id === pickers.agentOptionId)) || null

  return (
    // Only what shows takes the pointer (classes below): the room beside and between the tabs is the
    // conversation's.
    <form
      onSubmit={submit}
      className="relative"
      onPointerEnter={() => fold.set({ hovered: true })}
      onPointerLeave={() => fold.set({ hovered: false })}
      onFocus={(event) => {
        // Coming from outside: moving within, after a scroll folded the tabs, keeps them so.
        if (!event.currentTarget.contains(event.relatedTarget)) fold.set({ focused: true })
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) fold.set({ focused: false })
      }}
    >
      {suggestions.length > 0 && (
        <div className="pointer-events-auto">
          <SuggestionMenu
            label={typed === undefined ? "Files" : "Commands"}
            items={suggestions}
            index={selected}
            onPick={pick}
          />
        </div>
      )}
      {queue.length > 0 && (
        <ul aria-label="Queued messages" className="pointer-events-auto mb-1 flex flex-col gap-1">
          {queue.map((item) => (
            <li key={item.id} className="flex items-center gap-2 rounded-lg border border-dashed bg-background/80 px-3 py-1 backdrop-blur-sm">
              <span className="shrink-0 text-xs text-muted-foreground">Queued</span>
              <button
                type="button"
                title="Edit: takes it out of the queue and back into the box"
                onClick={() => {
                  onRemoveQueued(item.id)
                  setText((prev) => [item.text, prev].filter(Boolean).join("\n\n"))
                  setImages((prev) => [...item.images, ...prev].slice(0, MAX_IMAGES))
                  textarea.current?.focus()
                }}
                className="min-w-0 flex-1 truncate text-left hover:underline"
              >
                {item.text || "Image"}
              </button>
              <button
                type="button"
                aria-label={`Remove queued message: ${item.text}`}
                title="Remove"
                onClick={() => onRemoveQueued(item.id)}
                className="text-muted-foreground hover:text-foreground"
              >
                <XIcon className="size-3.5" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {/* What sticks up from behind the box. */}
      {behind}
      <InputGroup
        // The outline has its own colour while the box has the focus (--tg-focus).
        className={cn(
          // Slightly see-through: the conversation scrolls on under it (App.tsx).
          "pointer-events-auto bg-background/80 backdrop-blur-sm plain:rounded-xl plain:bg-tg-raised/90 plain:shadow-[var(--tg-raised-shadow)] plain:backdrop-blur-md",
          "has-[[data-slot=input-group-control]:focus-visible]:[&:not(:has([popover]_[data-slot=input-group-control]:focus-visible))]:border-tg-focus has-[[data-slot=input-group-control]:focus-visible]:[&:not(:has([popover]_[data-slot=input-group-control]:focus-visible))]:ring-tg-focus-ring",
          dragging && "border-tg-accent ring-3 ring-tg-accent/25"
        )}
        onDragOver={(event) => {
          if (!event.dataTransfer.types.includes("Files")) return
          event.preventDefault()
          setDragging(true)
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false)
        }}
        onDrop={(event) => {
          setDragging(false)
          if (attach(event.dataTransfer.files)) event.preventDefault()
        }}
      >
        {(images.length > 0 || imageNote) && (
          <InputGroupAddon align="block-start" className="flex-wrap gap-2">
            {images.map((image, i) => (
              <span key={i} className="relative">
                <img
                  src={`data:${image.mimeType};base64,${image.data}`}
                  alt={`Image ${i + 1} to send`}
                  className="size-14 rounded-md border object-cover"
                />
                <button
                  type="button"
                  aria-label={`Remove image ${i + 1}`}
                  onClick={() => setImages((prev) => prev.filter((_, j) => j !== i))}
                  className="absolute -top-1.5 -right-1.5 rounded-full border bg-background p-0.5"
                >
                  <XIcon className="size-3" />
                </button>
              </span>
            ))}
            {imageNote && <span className="text-xs text-muted-foreground">{imageNote}</span>}
          </InputGroupAddon>
        )}
        <InputGroupTextarea
          aria-label="Prompt"
          placeholder={`Ask ${connectorName ?? "the agent"}…`}
          ref={textarea}
          value={text}
          onSelect={(event) => setCursor(event.currentTarget.selectionStart)}
          onPaste={(event) => {
            if (attach(event.clipboardData.files)) event.preventDefault()
          }}
          onChange={(event) => {
            setCursor(event.target.selectionStart)
            setText(event.target.value)
            setIndex(0)
          }}
          onKeyDown={onKeyDown}
          disabled={disabled}
          rows={3}
        />
        {/* Wraps onto a second line when the box is too narrow for all pickers. */}
        <InputGroupAddon align="block-end" className="flex-wrap justify-end gap-2">
          {takesImages && (
            <>
              <InputGroupButton
                type="button"
                size="icon-xs"
                className="mr-auto"
                aria-label="Attach images"
                title="Attach images (or paste / drop them into the box)"
                disabled={disabled}
                onClick={() => filePicker.current?.click()}
              >
                <ImagePlusIcon />
              </InputGroupButton>
              <input
                ref={filePicker}
                type="file"
                accept={IMAGE_TYPES.join(",")}
                multiple
                hidden
                onChange={(event) => {
                  if (event.target.files) attach(event.target.files)
                  event.target.value = ""
                }}
              />
            </>
          )}
          {/* The agent config, then model and effort in one picker; the rest behind Settings2. */}
          {agentOption && (
            <AgentSelect
              profileId={pickers.profileId}
              connectorId={pickers.connectorId}
              option={agentOption}
              readOnly={locked}
              onChange={(value) => pickers.onOptionChange(agentOption.id, value)}
            />
          )}
          {(modelOption || effortOption || pickers.blocked) && (
            <ModelSelect
              profileId={pickers.profileId}
              connectorId={pickers.connectorId}
              model={modelOption}
              effort={effortOption}
              readOnly={locked}
              onChange={pickers.onOptionChange}
              connectors={pickers.connectors}
              models={pickers.models}
              onSwitch={pickers.onSwitchConnector}
              blocked={pickers.blocked}
            />
          )}
          <SessionSettings
            title={`${connectorName ?? "Agent"} settings`}
            options={options?.filter((o) => !isMainOption(o) && o !== agentOption) ?? []}
            locked={locked}
            onOptionChange={pickers.onOptionChange}
            usage={usage}
            onCompact={onCompact}
            quota={quota}
            open={settingsOpen}
            onOpenChange={onSettingsOpenChange}
          />
          <ContextStatus usage={usage} onCompact={onCompact} />
          {/* aria-disabled, not disabled: InputGroup dims itself when any child is disabled. */}
          {running && (
            <InputGroupButton
              type="button"
              variant="accent"
              size="icon-xs"
              className="rounded-full aria-disabled:pointer-events-none aria-disabled:opacity-50"
              aria-disabled={stopping}
              aria-label={stopping ? "Stopping" : "Stop"}
              title={stopping ? "Stopping…" : "Stop"}
              onClick={() => {
                if (!stopping) onStop()
              }}
            >
              <SquareIcon className="size-2 fill-current" />
            </InputGroupButton>
          )}
          {/* While a reply runs, only with something to queue; then neutral, as Stop has the accent
              (one filled accent button per view). */}
          {(!running || canSend) && (
            <InputGroupButton
              type="submit"
              variant={running ? "default" : "accent"}
              size="icon-xs"
              className="rounded-full aria-disabled:pointer-events-none aria-disabled:opacity-50"
              aria-disabled={!canSend}
              aria-label={running ? "Queue message" : "Send"}
              title={running ? "Send when the reply is done" : "Send"}
            >
              <ArrowUpIcon />
            </InputGroupButton>
          )}
        </InputGroupAddon>
      </InputGroup>
    </form>
  )
}
