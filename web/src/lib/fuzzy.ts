/**
 * The items whose name matches what was typed: those that contain every word, in their order. When
 * none does, those that have the letters in this order ("acrun" finds "access.runtime"), the
 * tightest match first.
 */
export function fuzzyFilter<T>(items: T[], query: string, nameOf: (item: T) => string): T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return items
  const containing = items.filter((item) => words.every((word) => nameOf(item).toLowerCase().includes(word)))
  if (containing.length > 0) return containing
  const letters = words.join("")
  return items
    .map((item) => ({ item, span: spanOf(nameOf(item).toLowerCase(), letters) }))
    .filter((match) => match.span !== null)
    .sort((a, b) => a.span! - b.span!)
    .map((match) => match.item)
}

/** The length of the shortest part of `name` that has `letters` in order; null without one. */
function spanOf(name: string, letters: string): number | null {
  let best: number | null = null
  for (let start = name.indexOf(letters[0]); start !== -1; start = name.indexOf(letters[0], start + 1)) {
    let at = start
    for (let i = 1; i < letters.length && at !== -1; i++) at = name.indexOf(letters[i], at + 1)
    if (at === -1) break
    if (best === null || at - start < best) best = at - start
  }
  return best
}
