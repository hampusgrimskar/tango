/**
 * Colour themes beyond System / Light / Dark / Rounded / Darcula. Each has a `theme-<id>` class on
 * <html> with its palette in index.css, next to the `themed` class that derives the other tokens.
 * `base` decides the `light` or `dark` class (shadcn's `dark:` styles, code colours, diagrams).
 * Keep the ids in step with THEMES in server/src/settings-store.ts.
 */
export const EXTRA_THEMES = [
  { id: "tango-deep-space", name: "Tango Deep Space", base: "dark" },
  { id: "tango-abyss", name: "Tango Abyss", base: "dark" },
  { id: "tango-heaven", name: "Tango Heaven", base: "light" },
  { id: "soft-dark", name: "Soft Dark", base: "dark" },
  { id: "petrol-dimmed", name: "Petrol Dimmed", base: "dark" },
  { id: "nord", name: "Nord", base: "dark" },
  { id: "catppuccin-latte", name: "Catppuccin Latte", base: "light" },
  { id: "catppuccin-frappe", name: "Catppuccin Frappé", base: "dark" },
  { id: "catppuccin-macchiato", name: "Catppuccin Macchiato", base: "dark" },
  { id: "catppuccin-mocha", name: "Catppuccin Mocha", base: "dark" },
  { id: "paper", name: "Paper", base: "light" },
  { id: "rose-pine", name: "Rosé Pine", base: "dark" },
  { id: "one-dark", name: "One Dark", base: "dark" },
  { id: "monokai-pro", name: "Monokai Pro", base: "dark" },
  { id: "ayu-mirage", name: "Ayu Mirage", base: "dark" },
  { id: "github-light", name: "GitHub Light", base: "light" },
  { id: "github-dark", name: "GitHub Dark", base: "dark" },
] as const

export type ExtraThemeId = (typeof EXTRA_THEMES)[number]["id"]

/** The extra theme with this id, if it is one. */
export function extraTheme(id: string) {
  return EXTRA_THEMES.find((theme) => theme.id === id)
}
