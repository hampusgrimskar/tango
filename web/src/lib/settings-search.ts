import { createContext, useContext } from "react"

import { fuzzyMatch } from "@/lib/fuzzy"

/** The settings dialog's search for one page; null while the search is empty. */
export const SettingsSearch = createContext<{
  query: string
  /** The page itself was found by its name: it shows all its settings. */
  all: boolean
} | null>(null)

/** Whether the dialog's search is in use: a page then shows only the settings that match. */
export const useSearching = () => useContext(SettingsSearch) !== null

/** Tells whether the search finds a setting: by its name, or by a word in its explanation as typed. */
export function useSettingMatch() {
  const search = useContext(SettingsSearch)
  return (name: string, explanation = "") =>
    !search || search.all || fuzzyMatch(name, search.query) || explanation.toLowerCase().includes(search.query)
}

/** Whether the search finds a page by its name. Not with one or two letters, which most names have. */
export const findsPage = (name: string, query: string) => query.length >= 3 && fuzzyMatch(name, query)
