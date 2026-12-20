import { useEffect } from "react"
import { PanelLeftIcon } from "lucide-react"

import { LogoMark } from "@/components/logo"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

/**
 * The bar along the top of the window: the small logo after the window controls, and the sessions
 * toggle at the sidebar's right edge (right after the logo while the sidebar is hidden). In the
 * desktop app it is the window's title bar (dragged to move the window): macOS draws its traffic
 * lights inside it ("hiddenInset"), Windows and Linux their buttons at its right end, in the
 * colours this sends (`setTitleBarColors`). In a browser it is the top row of the page.
 */
export function TitleBar({
  sidebarOpen,
  onToggleSidebar,
}: {
  sidebarOpen: boolean
  onToggleSidebar: () => void
}) {
  const desktop = typeof window !== "undefined" ? window.tangoDesktop : undefined
  const trafficLights = desktop?.platform === "darwin"
  useTitleBarColors()
  return (
    <header className="flex h-10 shrink-0 items-center border-b border-tg-line bg-tg-chrome select-none [-webkit-app-region:drag]">
      <div
        className={cn(
          "flex h-full shrink-0 items-center gap-2",
          trafficLights ? "pl-[78px]" : "pl-4",
          // The sidebar's width (App.tsx), so the toggle starts at its right edge.
          sidebarOpen ? "w-68 islands:w-[16.375rem]" : "pr-1"
        )}
      >
        <LogoMark className="size-[18px] shrink-0" />
        <span className="text-[13px] leading-none font-semibold text-tg-text-2">tango</span>
      </div>
      <Button
        variant="ghost"
        size="icon-sm"
        className={cn("ml-1 text-tg-text-muted hover:bg-tg-row-active hover:text-foreground [-webkit-app-region:no-drag]")}
        aria-label={sidebarOpen ? "Hide sessions" : "Show sessions"}
        title={sidebarOpen ? "Hide sessions" : "Show sessions"}
        aria-expanded={sidebarOpen}
        onClick={onToggleSidebar}
      >
        <PanelLeftIcon />
      </Button>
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
