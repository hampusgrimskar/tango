import { useEffect } from "react"
import { PanelLeftIcon } from "lucide-react"

import { LogoMark } from "@/components/logo"
import { SidePanelToggle } from "@/components/side-panel"
import { Button } from "@/components/ui/button"

/**
 * The bar along the top of the window: the small logo after the window controls with the sessions
 * toggle right after it, and the side panel toggle at the right end. In the desktop app it is the
 * window's title bar (dragged to move the window): macOS draws its traffic lights inside it
 * ("hiddenInset"), Windows and Linux their buttons at its right end, in the colours this sends
 * (`setTitleBarColors`). In a browser it is the top row of the page.
 */
export function TitleBar({
  sidebarOpen,
  onToggleSidebar,
  sidePanel,
}: {
  sidebarOpen: boolean
  onToggleSidebar: () => void
  /** The side panel's drawer icon; null while it has no views. */
  sidePanel: { open: boolean; onToggle: () => void } | null
}) {
  const desktop = typeof window !== "undefined" ? window.tangoDesktop : undefined
  const trafficLights = desktop?.platform === "darwin"
  useTitleBarColors()
  return (
    <header
      className={
        "flex h-10 shrink-0 items-center gap-2 border-b border-tg-line bg-tg-chrome select-none [-webkit-app-region:drag] " +
        // macOS: room for the traffic lights (they end at about 66 px). Windows and Linux: the
        // window buttons over the right end (the window controls overlay's area).
        (trafficLights ? "pr-1.5 pl-[88px]" : "pl-4 pr-[calc(100vw-env(titlebar-area-x,0px)-env(titlebar-area-width,100vw)+0.375rem)]")
      }
    >
      <LogoMark className="size-[18px] shrink-0" />
      <span className="text-[13px] leading-none font-semibold text-tg-text-2">tango</span>
      <Button
        variant="ghost"
        size="icon-sm"
        className="text-tg-text-muted hover:bg-tg-row-active hover:text-foreground [-webkit-app-region:no-drag]"
        aria-label={sidebarOpen ? "Hide sessions" : "Show sessions"}
        title={sidebarOpen ? "Hide sessions" : "Show sessions"}
        aria-expanded={sidebarOpen}
        onClick={onToggleSidebar}
      >
        <PanelLeftIcon />
      </Button>
      {sidePanel && (
        <div className="ml-auto text-tg-text-muted [-webkit-app-region:no-drag]">
          <SidePanelToggle open={sidePanel.open} onToggle={sidePanel.onToggle} />
        </div>
      )}
    </header>
  )
}

/** Windows and Linux: the window buttons drawn over the bar take its colours from the tokens. */
function useTitleBarColors() {
  useEffect(() => {
    const set = window.tangoDesktop?.setTitleBarColors
    if (!set || window.tangoDesktop?.platform === "darwin") return
    const send = () => {
      const style = getComputedStyle(document.documentElement)
      set({
        color: style.getPropertyValue("--tg-chrome").trim(),
        symbolColor: style.getPropertyValue("--tg-text-2").trim(),
      })
    }
    send()
    // The theme is a class on <html> (components/theme-provider.tsx).
    const observer = new MutationObserver(send)
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] })
    return () => observer.disconnect()
  }, [])
}
