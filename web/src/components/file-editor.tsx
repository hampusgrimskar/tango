import { defaultKeymap, history, historyKeymap } from "@codemirror/commands"
import { bracketMatching, defaultHighlightStyle, indentOnInput, LanguageDescription, syntaxHighlighting } from "@codemirror/language"
import { languages } from "@codemirror/language-data"
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search"
import { Annotation, Compartment, EditorState, type Extension } from "@codemirror/state"
import { oneDarkHighlightStyle } from "@codemirror/theme-one-dark"
import { drawSelection, EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers } from "@codemirror/view"
import { Eye, Pencil } from "lucide-react"
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react"

import { Markdown } from "@/components/markdown"
import { Button } from "@/components/ui/button"
import { ViewerBar } from "@/components/viewer-header"
import type { FileContentInfo, FileSaveResult } from "@/lib/agent"
import { useIsDark } from "@/lib/use-is-dark"

/** Autosave runs this long after the last edit (user's choice, like IntelliJ's idle save). */
export const AUTOSAVE_MS = 500

/** Marks a change that comes from the disk, not from the user: it does not start an autosave. */
const fromDisk = Annotation.define<boolean>()

/** The editor's colours follow the app's CSS variables; only the syntax colours differ between light and dark. */
function themeFor(dark: boolean): Extension {
  return [
    EditorView.theme(
      {
        "&": { height: "100%", backgroundColor: "transparent", color: "var(--foreground)", fontSize: "var(--code-size)" },
        "&.cm-focused": { outline: "none" },
        ".cm-scroller": { fontFamily: "inherit", lineHeight: "1.25rem" },
        ".cm-content": { caretColor: "var(--foreground)" },
        ".cm-cursor": { borderLeftColor: "var(--foreground)" },
        ".cm-gutters": { backgroundColor: "transparent", color: "var(--muted-foreground)", border: "none" },
        ".cm-activeLine": { backgroundColor: "color-mix(in oklab, var(--muted) 60%, transparent)" },
        ".cm-activeLineGutter": { backgroundColor: "transparent", color: "var(--foreground)" },
        ".cm-selectionBackground": { backgroundColor: "color-mix(in oklab, var(--tg-text) 14%, transparent)" },
        "&.cm-focused .cm-selectionBackground": { backgroundColor: "color-mix(in oklab, var(--tg-text) 20%, transparent)" },
        ".cm-panels": { backgroundColor: "var(--background)", color: "var(--foreground)" },
        ".cm-panels input, .cm-panels button": { fontSize: "inherit" },
      },
      { dark }
    ),
    syntaxHighlighting(dark ? oneDarkHighlightStyle : defaultHighlightStyle, { fallback: true }),
  ]
}

/** Replaces the document with `text`, touching only the part that differs so the cursor stays where it was. */
function replaceDoc(view: EditorView, text: string) {
  const old = view.state.doc.toString()
  let start = 0
  const max = Math.min(old.length, text.length)
  while (start < max && old.charCodeAt(start) === text.charCodeAt(start)) start++
  let endOld = old.length
  let endNew = text.length
  while (endOld > start && endNew > start && old.charCodeAt(endOld - 1) === text.charCodeAt(endNew - 1)) {
    endOld--
    endNew--
  }
  view.dispatch({ changes: { from: start, to: endOld, insert: text.slice(start, endNew) }, annotations: fromDisk.of(true) })
}

type Status = "saved" | "editing" | "saving" | "failed"

/**
 * The text of a file as an editor (CodeMirror 6) with autosave. `content` is the text on disk
 * when the tab opened and each time it was read again after a change. A change on disk while
 * everything typed is saved replaces the text; while unsaved edits exist a banner asks which
 * version to keep.
 */
export function FileEditor({
  path,
  content,
  saved,
  onSave,
  tools,
}: {
  /** Absolute. */
  path: string
  content: FileContentInfo
  /** The last answer to a save of this file. */
  saved: FileSaveResult | undefined
  onSave: (path: string, text: string, baseMtime: number | null, force?: boolean) => void
  /** The file's own buttons (its bookmark), at the end of the status row, after Preview. */
  tools?: ReactNode
}) {
  const dark = useIsDark()
  const markdown = /\.(md|markdown|mdx)$/i.test(path)
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  const [compartments] = useState(() => ({ language: new Compartment(), theme: new Compartment() }))
  /** What the disk had at the last read or save: the text, and its modified time for the server's check. */
  const base = useRef({ text: content.text, mtime: content.mtime })
  const initialText = useRef(content.text)
  /** The text of a save the server has not answered yet. */
  const inFlight = useRef<string | null>(null)
  const timer = useRef<number | undefined>(undefined)
  const force = useRef(false)
  const conflictRef = useRef(false)
  const handledContent = useRef(content)
  const handledSave = useRef(saved?.n ?? 0)
  const [status, setStatus] = useState<Status>("saved")
  const [conflict, setConflict] = useState<FileContentInfo | null>(null)
  const [preview, setPreview] = useState<string | null>(null)
  // A failed save shows at once (the rest of the answer is handled in the effect below).
  const [seenSave, setSeenSave] = useState(saved?.n ?? 0)
  if (saved && saved.n !== seenSave) {
    setSeenSave(saved.n)
    if (saved.error && !saved.conflict) setStatus("failed")
  }

  const latest = useRef({ onSave, path })
  useEffect(() => {
    latest.current = { onSave, path }
  })

  const setConflictState = useCallback((disk: FileContentInfo | null) => {
    conflictRef.current = disk !== null
    setConflict(disk)
  }, [])

  /** Sends the text if it differs from the disk's, and nothing is waiting for an answer. */
  const flush = useCallback(() => {
    window.clearTimeout(timer.current)
    timer.current = undefined
    const editor = view.current
    if (!editor || inFlight.current !== null || conflictRef.current) return
    const text = editor.state.doc.toString()
    if (text === base.current.text) {
      setStatus("saved")
      return
    }
    inFlight.current = text
    setStatus("saving")
    latest.current.onSave(latest.current.path, text, base.current.mtime, force.current)
  }, [])
  const flushRef = useRef(flush)
  useEffect(() => {
    flushRef.current = flush
  })

  const schedule = useCallback(() => {
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => flushRef.current(), AUTOSAVE_MS)
  }, [])

  // The editor lives as long as the tab shows it. Unsaved edits are sent when it goes away.
  useEffect(() => {
    if (!host.current) return
    const editor = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: initialText.current,
        extensions: [
          lineNumbers(),
          highlightActiveLineGutter(),
          highlightActiveLine(),
          history(),
          drawSelection(),
          indentOnInput(),
          bracketMatching(),
          highlightSelectionMatches(),
          markdown ? EditorView.lineWrapping : [],
          keymap.of([
            {
              key: "Mod-s",
              preventDefault: true,
              run: () => {
                flushRef.current()
                return true
              },
            },
            ...searchKeymap,
            ...historyKeymap,
            ...defaultKeymap,
          ]),
          EditorView.updateListener.of((update) => {
            if (!update.docChanged || update.transactions.every((t) => t.annotation(fromDisk))) return
            setStatus("editing")
            schedule()
          }),
          EditorView.domEventHandlers({ blur: () => flushRef.current() }),
          compartments.theme.of([]),
          compartments.language.of([]),
        ],
      }),
    })
    view.current = editor
    return () => {
      flushRef.current()
      window.clearTimeout(timer.current)
      editor.destroy()
      view.current = null
    }
  }, [compartments, markdown, schedule])

  useEffect(() => {
    view.current?.dispatch({ effects: compartments.theme.reconfigure(themeFor(dark)) })
  }, [dark, compartments])

  useEffect(() => {
    const description = LanguageDescription.matchFilename(languages, path.split("/").pop() ?? path)
    if (!description) return
    let cancelled = false
    void description.load().then((support) => {
      if (!cancelled) view.current?.dispatch({ effects: compartments.language.reconfigure(support) })
    })
    return () => {
      cancelled = true
    }
  }, [path, compartments])

  // The answer to a save.
  useEffect(() => {
    if (!saved || saved.n === handledSave.current) return
    handledSave.current = saved.n
    const sent = inFlight.current
    if (sent === null) return
    inFlight.current = null
    if (saved.conflict) {
      // The file changed on disk: its text comes again (FileTab asks), and the "content" effect decides.
      return
    }
    if (saved.error) return
    base.current = { text: sent, mtime: saved.mtime }
    force.current = false
    if (view.current && view.current.state.doc.toString() !== sent) {
      setStatus("editing")
      schedule()
    } else {
      setStatus("saved")
    }
  }, [saved, schedule])

  // The text on disk was read again.
  useEffect(() => {
    if (content === handledContent.current) return
    handledContent.current = content
    const editor = view.current
    if (!editor) return
    // What the disk had when we last read or saved it: nothing changed there, or this text is older.
    if (content.text === base.current.text || (content.mtime !== null && base.current.mtime !== null && content.mtime < base.current.mtime)) {
      if (content.text === base.current.text && content.mtime !== null) base.current = { text: base.current.text, mtime: content.mtime }
      return
    }
    const doc = editor.state.doc.toString()
    if (content.text === doc || content.text === inFlight.current) {
      // Our own save, or the same text written by someone else.
      base.current = { text: content.text, mtime: content.mtime }
      if (content.text === doc) {
        inFlight.current = null
        setConflictState(null)
        setStatus("saved")
      }
      return
    }
    if (doc === base.current.text && inFlight.current === null && timer.current === undefined) {
      // Everything typed is saved: the new text from disk replaces it.
      replaceDoc(editor, content.text)
      base.current = { text: content.text, mtime: content.mtime }
      setStatus("saved")
      return
    }
    // Unsaved edits and a different text on disk: the user chooses.
    inFlight.current = null
    setConflictState(content)
  }, [content, setConflictState])

  const keepMine = () => {
    force.current = true
    setConflictState(null)
    flush()
  }

  const takeDisk = () => {
    const editor = view.current
    if (!editor || !conflict) return
    replaceDoc(editor, conflict.text)
    base.current = { text: conflict.text, mtime: conflict.mtime }
    force.current = false
    setConflictState(null)
    setStatus("saved")
  }

  const failure = saved?.error ?? ""
  const label = conflict
    ? "Not saved"
    : status === "saved"
      ? "Saved"
      : status === "editing"
        ? "Editing…"
        : status === "saving"
          ? "Saving…"
          : `Not saved: ${failure}`

  return (
    <div className="flex h-full min-h-0 flex-col">
      <ViewerBar
        start={
          <span role="status" className={status === "failed" ? "truncate text-destructive" : "truncate"}>
            {label}
          </span>
        }
      >
        {markdown && (
          <Button
            variant="ghost"
            size="xs"
            aria-pressed={preview !== null}
            onClick={() => setPreview(preview === null ? (view.current?.state.doc.toString() ?? "") : null)}
          >
            {preview === null ? <Eye /> : <Pencil />}
            {preview === null ? "Preview" : "Edit"}
          </Button>
        )}
        {tools}
      </ViewerBar>
      {conflict && (
        <div role="alert" className="flex flex-wrap items-center gap-2 border-b bg-muted px-3 py-2 text-xs">
          <span className="mr-auto">The file changed on disk while you have unsaved edits.</span>
          <Button size="xs" variant="outline" onClick={keepMine}>
            Keep mine
          </Button>
          <Button size="xs" variant="outline" onClick={takeDisk}>
            Take disk
          </Button>
        </div>
      )}
      {preview !== null && (
        <div className="min-h-0 flex-1 overflow-auto">
          <div className="mx-auto max-w-3xl px-6 py-4">
            <Markdown text={preview} />
          </div>
        </div>
      )}
      <div ref={host} aria-label={`Editor for ${path}`} className={`min-h-0 flex-1 font-mono ${preview === null ? "" : "hidden"}`} />
    </div>
  )
}
