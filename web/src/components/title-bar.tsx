import { useEffect, useLayoutEffect, useRef, type ReactNode, type RefObject } from "react"
import { PanelBottomIcon, PanelLeftIcon, PanelRightIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { formatBinding, useKeybinds } from "@/lib/keybinds"
import { cn } from "@/lib/utils"

/**
 * The top row of the window has no bar of its own: each column (sessions, chat, viewer, side
 * panel) reaches the top in its own colour and starts with a 40 px row. The sessions
 * toggle lies over its left end (`TitleBarStart`), the side panel's and the terminal's toggles over its
 * right end (`TitleBarEnd`); the column under them keeps that room free (`HeaderRow`). In the Rounded
 * themes the row lies on the window itself and the rounded boxes start under it. In the
 * desktop app the row is the window's title bar: its empty parts move the window, macOS draws its
 * traffic lights at the left, Windows and Linux their buttons at the right.
 *
 * Electron adds up the drag areas and takes out the no-drag ones in the order of the page, so a
 * drag area must never lie over another part's buttons: HeaderRow's leaves out the room it keeps free.
 */

const desktop = typeof window !== "undefined" ? window.tangoDesktop : undefined
const trafficLights = desktop?.platform === "darwin"

/**
 * Where the sessions toggle starts. macOS has the traffic lights first: they end at 74 px at
 * most (macOS 26) and do not grow with the page's zoom, so the room for them is divided by it
 * (`--tg-zoom`, set by useTrafficLights).
 */
const START_PADDING = trafficLights ? "calc(78px / var(--tg-zoom, 1))" : "10px"
/** The width TitleBarStart takes with the sessions hidden: the toggle is 28 px. */
const START_WIDTH = `calc(${START_PADDING} + 28px)`
/** The width of the window buttons on Windows and Linux (the window controls overlay); else 0. */
const WINDOW_BUTTONS = "(100vw - env(titlebar-area-x, 0px) - env(titlebar-area-width, 100vw))"
/** The width TitleBarEnd takes, with 6 px on both sides (it measures itself). */
export const TITLE_BAR_END_WIDTH = `calc(${WINDOW_BUTTONS} + var(--tg-title-end, 56px) + 12px)`

/** The sessions toggle, always in the same place. */
export function TitleBarStart({ sidebarOpen, onToggleSidebar }: { sidebarOpen: boolean; onToggleSidebar: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  useTrafficLights(ref)
  return (
    <div
      ref={ref}
      style={{ paddingLeft: START_PADDING }}
      className={cn(
        "absolute top-0 left-0 z-30 flex h-10 items-center select-none [-webkit-app-region:drag]",
        // Over the open sessions the whole width of their column moves the window.
        sidebarOpen && "w-68 islands:w-64"
      )}
    >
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

/** The project's profile, the terminal drawer's toggle, then the side panel's: none while it has no view to show. */
export function TitleBarEnd({
  profile,
  terminal,
  sidePanel,
}: {
  /** The profile menu, before a divider. */
  profile: ReactNode
  /** `at`: where the button is, for a menu under it. */
  terminal: { open: boolean; onToggle: (at: DOMRect) => void }
  sidePanel: { open: boolean; onToggle: () => void; available: boolean }
}) {
  const key = useKeybinds().terminal
  useWindowButtonColors(sidePanel.open)
  // Its width changes with the toggles offered: the rows under it read it from here.
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    const measure = () => document.documentElement.style.setProperty("--tg-title-end", `${element.offsetWidth}px`)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  return (
    <div
      ref={ref}
      style={{ right: `calc(${WINDOW_BUTTONS} + 6px)` }}
      className="absolute top-0 z-30 flex h-10 items-center [-webkit-app-region:no-drag]"
    >
      {profile && (
        <>
          {profile}
          <span aria-hidden className="mx-1.5 h-4 w-px bg-tg-line" />
        </>
      )}
      <Button
        variant="ghost"
        size="icon-sm"
        className="text-tg-text-muted hover:bg-tg-nav-hover hover:text-foreground aria-expanded:bg-tg-row-active aria-expanded:text-tg-accent"
        aria-label={terminal.open ? "Hide the terminal" : "Show a terminal"}
        aria-expanded={terminal.open}
        title={`${terminal.open ? "Hide the terminal" : "Show a terminal"}${key ? ` (${formatBinding(key)})` : ""}`}
        onClick={(event) => terminal.onToggle(event.currentTarget.getBoundingClientRect())}
      >
        <PanelBottomIcon />
      </Button>
      {sidePanel.available && (
        <Button
          variant="ghost"
          size="icon-sm"
          className="text-tg-text-muted hover:bg-tg-nav-hover hover:text-foreground aria-expanded:bg-transparent aria-expanded:hover:bg-tg-nav-hover"
          aria-label={sidePanel.open ? "Hide the side panel" : "Show the side panel"}
          title={sidePanel.open ? "Hide the side panel" : "Show the side panel"}
          aria-expanded={sidePanel.open}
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
 * column left of the side panel, so TitleBarStart or TitleBarEnd lies over it. The open side panel
 * (`--tg-side-width`, set in App.tsx) takes TitleBarEnd over, or most of it when it is narrow. Buttons in it need the class `no-drag`.
 */
export function HeaderRow({ start, end, className, children }: { start: boolean; end: boolean; className?: string; children: ReactNode }) {
  return (
    <div
      style={{ paddingLeft: start ? START_WIDTH : 0, paddingRight: end ? `max(0px, ${TITLE_BAR_END_WIDTH} - var(--tg-side-width, 0px))` : 0 }}
      className="h-10 shrink-0 transition-[padding] duration-200 ease-out motion-reduce:transition-none"
    >
      <div className={cn("@container flex h-full min-w-0 items-center gap-2 px-3 select-none [-webkit-app-region:drag]", className)}>
        {children}
      </div>
    </div>
  )
}

/**
 * macOS: the traffic lights stay in line with the toggle. The system draws them, so they do not
 * follow the page's zoom by themselves. The toggle stays as far from them at every zoom.
 */
function useTrafficLights(row: RefObject<HTMLDivElement | null>) {
  useLayoutEffect(() => {
    const set = window.tangoDesktop?.setTrafficLightsCentre
    if (!set || !trafficLights) return
    const send = () => {
      document.documentElement.style.setProperty("--tg-zoom", String(window.tangoDesktop?.zoomFactor?.() ?? 1))
      const rect = row.current?.getBoundingClientRect()
      if (rect) set(rect.top + rect.height / 2)
    }
    send()
    // Zooming resizes the page.
    window.addEventListener("resize", send)
    return () => window.removeEventListener("resize", send)
  }, [row])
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
