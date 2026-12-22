import { useEffect, type ReactNode } from "react"
import { PanelLeftIcon, PanelRightIcon, SquareTerminalIcon } from "lucide-react"

import { LogoMark } from "@/components/logo"
import { Button } from "@/components/ui/button"
import { formatBinding, useKeybinds } from "@/lib/keybinds"
import { cn } from "@/lib/utils"

/**
 * The top row of the window has no bar of its own: each column (sessions, chat, viewer, side
 * panel) reaches the top in its own colour and starts with a 40 px row. The logo and the sessions
 * toggle lie over its left end (`TitleBarStart`), the terminal and side panel toggles over its
 * right end (`TitleBarEnd`); the column under them keeps that room free (`HeaderRow`). In the
 * desktop app the row is the window's title bar: its empty parts move the window, macOS draws its
 * traffic lights at the left, Windows and Linux their buttons at the right.
 *
 * Electron adds up the drag areas and takes out the no-drag ones in the order of the page, so a
 * drag area must never lie over another part's buttons: HeaderRow's leaves out the room it keeps free.
 */

const desktop = typeof window !== "undefined" ? window.tangoDesktop : undefined
const trafficLights = desktop?.platform === "darwin"

/** The width TitleBarStart takes, in px; macOS has the traffic lights first (they end at about 66 px). */
const START_WIDTH = trafficLights ? 200 : 128
/** The width of the window buttons on Windows and Linux (the window controls overlay); else 0. */
const WINDOW_BUTTONS = "(100vw - env(titlebar-area-x, 0px) - env(titlebar-area-width, 100vw))"
/** The width TitleBarEnd takes. */
export const TITLE_BAR_END_WIDTH = `calc(${WINDOW_BUTTONS} + 72px)`

/** The logo and the sessions toggle. */
export function TitleBarStart({ sidebarOpen, onToggleSidebar }: { sidebarOpen: boolean; onToggleSidebar: () => void }) {
  return (
    <div
      style={{ paddingLeft: trafficLights ? 88 : 16 }}
      className={cn(
        "absolute top-0 left-0 z-30 flex h-10 items-center gap-2 select-none [-webkit-app-region:drag]",
        // Over the open sessions the whole width of their column moves the window.
        sidebarOpen && "w-68 islands:w-64"
      )}
    >
      <LogoMark className="size-[18px] shrink-0" />
      <span className="text-[13px] leading-none font-semibold text-tg-text-2">tango</span>
      <Button
        variant="ghost"
        size="icon-sm"
        className="text-tg-text-muted hover:bg-tg-row-active hover:text-foreground aria-expanded:bg-transparent aria-expanded:hover:bg-tg-row-active [-webkit-app-region:no-drag]"
        aria-label={sidebarOpen ? "Hide sessions" : "Show sessions"}
        title={sidebarOpen ? "Hide sessions" : "Show sessions"}
        aria-expanded={sidebarOpen}
        onClick={onToggleSidebar}
      >
        <PanelLeftIcon />
      </Button>
    </div>
  )
}

/** The terminal drawer's and the side panel's toggles. */
export function TitleBarEnd({
  terminal,
  sidePanel,
}: {
  terminal: { open: boolean; onToggle: () => void }
  /** Null while the side panel has no views. */
  sidePanel: { open: boolean; onToggle: () => void } | null
}) {
  const key = useKeybinds().terminal
  useWindowButtonColors(sidePanel?.open ?? false)
  const toggle = "text-tg-text-muted hover:bg-tg-nav-hover hover:text-foreground aria-expanded:bg-transparent aria-expanded:text-foreground aria-expanded:hover:bg-tg-nav-hover"
  return (
    <div
      style={{ right: `calc(${WINDOW_BUTTONS} + 6px)` }}
      className="absolute top-0 z-30 flex h-10 items-center gap-1 [-webkit-app-region:no-drag]"
    >
      <Button
        variant="ghost"
        size="icon-sm"
        className={toggle}
        aria-label={terminal.open ? "Hide the terminal" : "Show the terminal"}
        aria-expanded={terminal.open}
        title={`${terminal.open ? "Hide" : "Show"} the terminal${key ? ` (${formatBinding(key)})` : ""}`}
        onClick={terminal.onToggle}
      >
        <SquareTerminalIcon />
      </Button>
      {sidePanel && (
        <Button
          variant="ghost"
          size="icon-sm"
          className={toggle}
          aria-label={sidePanel.open ? "Hide the side panel" : "Show the side panel"}
          aria-expanded={sidePanel.open}
          title={sidePanel.open ? "Hide the side panel" : "Show the side panel"}
          onClick={sidePanel.onToggle}
        >
          <PanelRightIcon />
        </Button>
      )}
    </div>
  )
}

/**
 * The top row of the chat or the viewer. `start` and `end`: it is the leftmost or rightmost
 * column, so TitleBarStart or TitleBarEnd lies over it. Buttons in it need the class `no-drag`.
 */
export function HeaderRow({ start, end, className, children }: { start: boolean; end: boolean; className?: string; children: ReactNode }) {
  return (
    <div
      style={{ paddingLeft: start ? START_WIDTH : 0, paddingRight: end ? TITLE_BAR_END_WIDTH : 0 }}
      className="h-10 shrink-0 transition-[padding] duration-200 ease-out motion-reduce:transition-none islands:h-7"
    >
      <div className={cn("@container flex h-full min-w-0 items-center gap-2 px-3 select-none [-webkit-app-region:drag]", className)}>
        {children}
      </div>
    </div>
  )
}

/** Windows and Linux: the window buttons take the colour of the column under them. */
function useWindowButtonColors(overSidePanel: boolean) {
  useEffect(() => {
    const set = window.tangoDesktop?.setTitleBarColors
    if (!set || trafficLights) return
    const send = () => {
      const style = getComputedStyle(document.documentElement)
      // The Rounded themes have the window's own layer there, around the rounded boxes.
      const rounded = document.documentElement.classList.contains("islands")
      set({
        color: style.getPropertyValue(rounded ? "--tg-root" : overSidePanel ? "--tg-side" : "--tg-bg").trim(),
        symbolColor: style.getPropertyValue("--tg-text-2").trim(),
      })
    }
    send()
    // The theme is a class on <html> (components/theme-provider.tsx).
    const observer = new MutationObserver(send)
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] })
    return () => observer.disconnect()
  }, [overSidePanel])
}
