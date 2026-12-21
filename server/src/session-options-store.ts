import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
import path from "node:path"
import { DATA_DIR } from "./data-dir.js"

import type { ConfigOption } from "./acp-session.js"

/** Where each agent's last reported settings are kept. */
export const DEFAULT_OPTIONS_FILE = path.join(DATA_DIR, "session-options.json")

/** The settings an agent's session last reported: what the pickers show before a new session is up. */
export interface RememberedOptions {
  options: ConfigOption[]
  /** The agent takes images in prompts. */
  images: boolean
}

/**
 * The last settings (model, effort, agent config, ...) of each agent's session, by connector id, so
 * the UI can show them while a new session starts. Writes are atomic and in order; the file is
 * readable only by the user.
 */
export class SessionOptionsStore {
  private entries: Promise<Map<string, RememberedOptions>> | undefined
  private writing = Promise.resolve()

  constructor(private readonly file: string) {}

  private load() {
    this.entries ??= readFile(this.file, "utf8")
      .then((text) => {
        const parsed = JSON.parse(text) as { connectors?: Record<string, unknown> } | null
        const entries = new Map<string, RememberedOptions>()
        for (const [id, value] of Object.entries(parsed?.connectors ?? {})) {
          const entry = value as { options?: unknown; images?: unknown } | null
          if (!Array.isArray(entry?.options)) continue
          entries.set(id, { options: entry.options as ConfigOption[], images: entry.images === true })
        }
        return entries
      })
      .catch(() => new Map<string, RememberedOptions>()) // missing or unreadable: none yet
    return this.entries
  }

  /** All remembered settings, by connector id. */
  async all(): Promise<Record<string, RememberedOptions>> {
    return Object.fromEntries(await this.load())
  }

  /** Remembers a connector's settings; returns true if they differ from the remembered ones. */
  async set(connectorId: string, value: RememberedOptions): Promise<boolean> {
    const entries = await this.load()
    const next = { options: structuredClone(value.options), images: value.images }
    if (JSON.stringify(entries.get(connectorId)) === JSON.stringify(next)) return false
    entries.set(connectorId, next)
    const write = async () => {
      await mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 })
      const temp = `${this.file}.${process.pid}.tmp`
      await writeFile(temp, JSON.stringify({ connectors: Object.fromEntries(entries) }, null, 2) + "\n", { mode: 0o600 })
      await rename(temp, this.file)
    }
    this.writing = this.writing.then(write, write)
    await this.writing
    return true
  }
}
