/**
 * The Git view's edges and sizes (user). Left and right edge: 12 px from the panel's sides. A mark at the
 * left edge (chevron, checkbox, graph, change letter) is 14 px wide with 6 px after it, so the text
 * behind it starts 20 px in. Two text sizes: MAIN for names and titles, SMALL for details.
 */
export const EDGE = "px-3"
/** A list, and a row of it with a hover backdrop: the backdrop reaches past the edge, the content does not. */
export const LIST = "px-1"
export const ROW = "px-2"
export const MARK = "size-3.5"
export const MARK_COLUMN = "w-3.5"
export const GAP = "gap-1.5"
export const MAIN = "text-xs"
export const SMALL = "text-[11px] leading-4"
/** A count in a pill. */
export const PILL = `rounded-full bg-tg-pill px-1.5 font-mono ${SMALL}`
