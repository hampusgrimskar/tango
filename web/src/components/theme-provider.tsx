import * as React from "react"

import { actionForEvent, hasCommandModifier, isEditableTarget, resolveKeybinds } from "@/lib/keybinds"
import { getSetting, setSetting, useSetting } from "@/lib/settings"
import { extraTheme, type ExtraThemeId } from "@/lib/themes"

/**
 * "rounded-*": the same colours, with the main area as a rounded island (`islands:` in CSS).
 * "darcula": IntelliJ's Darcula colours on the dark theme (the `darcula` class in index.css).
 */
export type Theme =
  | "dark"
  | "light"
  | "system"
  | "rounded-dark"
  | "rounded-light"
  | "darcula"
  | "rounded-darcula"
  | ExtraThemeId
type ResolvedTheme = "dark" | "light"

/** The light or dark base of a theme other than "system". */
function baseOf(theme: Exclude<Theme, "system">): ResolvedTheme {
  const extra = extraTheme(theme)
  if (extra) return extra.base
  return theme === "light" || theme === "rounded-light" ? "light" : "dark"
}

type ThemeProviderProps = {
  children: React.ReactNode
  defaultTheme?: Theme
  disableTransitionOnChange?: boolean
}

type ThemeProviderState = {
  theme: Theme
  setTheme: (theme: Theme) => void
}

const COLOR_SCHEME_QUERY = "(prefers-color-scheme: dark)"

const ThemeProviderContext = React.createContext<
  ThemeProviderState | undefined
>(undefined)

function getSystemTheme(): ResolvedTheme {
  if (window.matchMedia(COLOR_SCHEME_QUERY).matches) {
    return "dark"
  }

  return "light"
}

function disableTransitionsTemporarily() {
  const style = document.createElement("style")
  style.appendChild(
    document.createTextNode(
      "*,*::before,*::after{-webkit-transition:none!important;transition:none!important}"
    )
  )
  document.head.appendChild(style)

  return () => {
    window.getComputedStyle(document.body)
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        style.remove()
      })
    })
  }
}

export function ThemeProvider({
  children,
  defaultTheme = "system",
  disableTransitionOnChange = true,
  ...props
}: ThemeProviderProps) {
  // An app setting (lib/settings.ts): kept in ~/.tango/settings.json, with a local copy.
  const theme = useSetting("theme") ?? defaultTheme

  const setTheme = React.useCallback((nextTheme: Theme) => setSetting("theme", nextTheme), [])

  const applyTheme = React.useCallback(
    (chosenTheme: Theme) => {
      const root = document.documentElement
      // "System" (also the first launch, with no theme stored) is Rounded Light or Rounded Dark.
      const nextTheme = chosenTheme === "system" ? (`rounded-${getSystemTheme()}` as const) : chosenTheme
      const resolvedTheme = baseOf(nextTheme)
      const restoreTransitions = disableTransitionOnChange
        ? disableTransitionsTemporarily()
        : null

      root.classList.remove("light", "dark")
      root.classList.add(resolvedTheme)
      root.classList.toggle("islands", nextTheme.startsWith("rounded-"))
      root.classList.toggle("darcula", nextTheme.endsWith("darcula"))
      // An extra theme (lib/themes.ts): `themed` derives the tokens, `theme-<id>` has the palette.
      const extraId = extraTheme(nextTheme)?.id
      for (const name of [...root.classList]) if (name.startsWith("theme-")) root.classList.remove(name)
      root.classList.toggle("themed", extraId !== undefined)
      if (extraId) root.classList.add(`theme-${extraId}`)

      if (restoreTransitions) {
        restoreTransitions()
      }
    },
    [disableTransitionOnChange]
  )

  React.useEffect(() => {
    applyTheme(theme)
    // Desktop app: without this macOS draws a light window's bright top edge around a dark theme.
    window.tangoDesktop?.setAppearance?.(theme === "system" ? "system" : baseOf(theme))

    if (theme !== "system") {
      return undefined
    }

    const mediaQuery = window.matchMedia(COLOR_SCHEME_QUERY)
    const handleChange = () => {
      applyTheme("system")
    }

    mediaQuery.addEventListener("change", handleChange)

    return () => {
      mediaQuery.removeEventListener("change", handleChange)
    }
  }, [theme, applyTheme])

  React.useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      // The key is set in the settings (lib/keybinds.ts); a plain one is not for fields.
      const keys = resolveKeybinds(getSetting("keybinds"))
      if (actionForEvent(event, keys) !== "theme") {
        return
      }

      if (!hasCommandModifier(keys.theme ?? "") && isEditableTarget(event.target)) {
        return
      }

      const currentTheme = getSetting("theme") ?? defaultTheme
      const extra = extraTheme(currentTheme)
      const nextTheme: Theme =
        extra
          ? extra.base === "dark" ? "light" : "dark"
          : currentTheme === "rounded-dark" || currentTheme === "rounded-darcula"
          ? "rounded-light"
          : currentTheme === "rounded-light"
            ? "rounded-dark"
            : currentTheme === "darcula"
              ? "light"
            : currentTheme === "dark"
          ? "light"
          : currentTheme === "light"
            ? "dark"
            : getSystemTheme() === "dark"
              ? "rounded-light"
              : "rounded-dark"
      setSetting("theme", nextTheme)
    }

    window.addEventListener("keydown", handleKeyDown)

    return () => {
      window.removeEventListener("keydown", handleKeyDown)
    }
  }, [defaultTheme])

  const value = React.useMemo(
    () => ({
      theme,
      setTheme,
    }),
    [theme, setTheme]
  )

  return (
    <ThemeProviderContext.Provider {...props} value={value}>
      {children}
    </ThemeProviderContext.Provider>
  )
}

export const useTheme = () => {
  const context = React.useContext(ThemeProviderContext)

  if (context === undefined) {
    throw new Error("useTheme must be used within a ThemeProvider")
  }

  return context
}
