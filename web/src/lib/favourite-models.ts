import { useCallback } from "react"

import { profileById, toggleFavourite, useProfiles, type FavouriteKind, type Favourites } from "@/lib/profiles"

/**
 * The models or agent configs the user starred in a profile, by connector id (each agent has its
 * own ids); the pickers show these first and the rest behind "Show more…".
 */
export type { FavouriteKind, Favourites }

const NONE: Favourites = {}

/** The starred values of one kind in a profile, and a way to star or unstar one. Without `profileId`: the first profile. */
export function useFavourites(kind: FavouriteKind, profileId?: string) {
  const state = useProfiles()
  const profile = profileId === undefined ? state.profiles[0] : profileById(state, profileId)
  const id = profile?.id
  const toggle = useCallback((connectorId: string, star: string) => id && void toggleFavourite(id, kind, connectorId, star), [id, kind])
  return { favourites: profile?.[kind] ?? NONE, toggle }
}

export const useFavouriteModels = (profileId?: string) => useFavourites("favouriteModels", profileId)
export const useFavouriteAgents = (profileId?: string) => useFavourites("favouriteAgents", profileId)
