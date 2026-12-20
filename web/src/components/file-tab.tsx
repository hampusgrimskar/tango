import { useEffect, useState } from "react"

import { FileEditor } from "@/components/file-editor"
import { HighlightedCode } from "@/components/highlighted-code"
import { Markdown } from "@/components/markdown"
import type { FileContentInfo, FileSaveResult } from "@/lib/agent"
import { languageForPath } from "@/lib/highlight"

/**
 * A file of the Files view in a tab of its own, as an editor with autosave. Asked for when the
 * tab opens, and again after the file changed (the server's text is dropped then; the text
 * shown stays until the new one arrives). A file the editor cannot save whole (binary, or
 * longer than the 512 KB the server sends) is shown read-only: Markdown rendered, code highlighted.
 */
export function FileTab({
  path,
  exists,
  content,
  saved,
  onRequest,
  onSave,
}: {
  /** Absolute. */
  path: string
  /** False once the file is gone. */
  exists: boolean
  content: FileContentInfo | undefined
  /** The last answer to a save of this file. */
  saved: FileSaveResult | undefined
  onRequest: (path: string) => void
  onSave: (path: string, text: string, baseMtime: number | null, force?: boolean) => void
}) {
  useEffect(() => {
    if (exists && !content) onRequest(path)
  }, [exists, content, path, onRequest])
  // Back in the window: the file may have been changed meanwhile by the agent or another program.
  useEffect(() => {
    if (!exists) return
    const ask = () => onRequest(path)
    window.addEventListener("focus", ask)
    return () => window.removeEventListener("focus", ask)
  }, [exists, path, onRequest])
  // The last text received stays on screen while the next one is asked for.
  const [last, setLast] = useState(content)
  if (content && content !== last) setLast(content)
  const shown = content ?? last
  const editable = exists && shown !== undefined && !shown.error && !shown.binary && !shown.truncated
  const markdown = /\.(md|markdown|mdx)$/i.test(path)
  const language = languageForPath(path)
  return (
    <section aria-label={`File ${path}`} className="flex h-full min-w-0 flex-col bg-background">
      <div className="border-b px-3 py-1 text-xs text-muted-foreground">
        <span className="block truncate font-mono" title={path}>
          {path}
        </span>
      </div>
      {editable ? (
        <div className="min-h-0 flex-1">
          <FileEditor path={path} content={shown} saved={saved} onSave={onSave} />
        </div>
      ) : (
      <div className="min-h-0 flex-1 overflow-auto">
        {!exists ? (
          <p className="p-3 text-muted-foreground">The file is gone.</p>
        ) : !shown ? (
          <p className="p-3 text-muted-foreground">Loading…</p>
        ) : shown.error ? (
          <p role="alert" className="p-3 text-destructive">
            {shown.error}
          </p>
        ) : shown.binary ? (
          <p className="p-3 text-muted-foreground">Binary file.</p>
        ) : (
          <>
            {markdown ? (
              <div className="mx-auto max-w-3xl px-6 py-4">
                <Markdown text={shown.text} />
              </div>
            ) : (
              <pre className="p-3 font-mono text-[length:var(--code-size)] leading-5 whitespace-pre-wrap [overflow-wrap:anywhere]">
                {language ? <HighlightedCode code={shown.text} language={language} /> : <code>{shown.text}</code>}
              </pre>
            )}
            {shown.truncated && <p className="px-3 pb-3 text-xs text-muted-foreground">Only the first 512 KB are shown.</p>}
          </>
        )}
      </div>
      )}
    </section>
  )
}
