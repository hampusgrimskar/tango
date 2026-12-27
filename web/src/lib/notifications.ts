import { useCallback, useEffect, useRef, useState } from "react"

import type { SavedSession } from "@/lib/agent"
import { setSetting, useSetting } from "@/lib/settings"
import { sessionKey, sessionNews, type NewsMemory } from "@/lib/subsessions"

/**
 * Whether to notify: the user's choice in Tango ("on" / "off", none yet; an app setting, see
 * lib/settings.ts) and the browser's permission. The browser is asked only when the user turns
 * them on (it wants a click for it).
 */
export function useNotificationSetting() {
  const supported = typeof Notification !== "undefined"
  const choice = useSetting("notifications") ?? null
  const [permission, setPermission] = useState<NotificationPermission>(
    supported ? Notification.permission : "denied"
  )
  const choose = useCallback((value: "on" | "off") => setSetting("notifications", value), [])
  const enable = useCallback(async () => {
    choose("on")
    if (supported && Notification.permission === "default") {
      setPermission(await Notification.requestPermission())
    }
  }, [choose, supported])
  const disable = useCallback(() => choose("off"), [choose])
  return {
    supported,
    enabled: choice !== "off" && permission === "granted",
    /** The browser refuses them; only its settings can change that. */
    blocked: supported && permission === "denied",
    /** Not chosen yet, and the browser would still ask. */
    undecided: supported && choice === null && permission === "default",
    enable,
    disable,
  }
}

export type NotificationSetting = ReturnType<typeof useNotificationSetting>

/**
 * Tells the user, while the window is not in front, when a session's reply is done or its agent
 * waits for an answer (also a session in the background); sessionNews decides which. The title
 * carries a dot until the window is in front again.
 */
export function useNotifications(
  sessions: SavedSession[],
  onOpen: (connectorId: string, sessionId: string) => void,
  enabled: boolean
) {
  const memory = useRef<NewsMemory>({ states: new Map(), held: new Set() })
  useEffect(() => {
    const result = sessionNews(memory.current, sessions)
    memory.current = result.memory
    if (document.hasFocus()) return
    for (const { session, message } of result.news) {
      if (!document.title.startsWith("● ")) document.title = `● ${document.title}`
      if (!enabled) continue
      const notification = new Notification(session.title || "Tango", { body: message, tag: sessionKey(session) })
      notification.onclick = () => {
        window.focus()
        onOpen(session.connectorId, session.id)
        notification.close()
      }
    }
  }, [sessions, onOpen, enabled])

  useEffect(() => {
    const clear = () => {
      document.title = document.title.replace(/^● /, "")
    }
    window.addEventListener("focus", clear)
    return () => window.removeEventListener("focus", clear)
  }, [])
}

/**
 * While any session waits for the user (a permission request): the window or tab title counts
 * them, "(2) Tango", the favicon gets the amber dot, and so does the dock icon in the desktop app.
 */
export function useAttention(sessions: SavedSession[]) {
  const count = sessions.filter((s) => s.state === "waiting").length
  useEffect(() => {
    // Keeps the "● " of useNotifications in front.
    const dot = document.title.startsWith("● ") ? "● " : ""
    const bare = document.title.replace(/^(● )?(\(\d+\) )?/, "")
    document.title = `${dot}${count ? `(${count}) ` : ""}${bare}`
    for (const link of document.querySelectorAll<HTMLLinkElement>('link[rel="icon"]')) {
      link.dataset.href ??= link.getAttribute("href") ?? ""
      link.href = count ? "/favicon-attention.svg" : link.dataset.href
    }
    window.tangoDesktop?.setAttention?.(count)
  }, [count])
}
