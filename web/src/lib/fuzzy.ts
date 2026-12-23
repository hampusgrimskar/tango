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

/**
 * Whether every typed word is in `text`, or close to one of its words: with letters left out
 * ("opus46" finds "claude-opus-4.6") or with one typing error ("modle", "themes" for "Theme").
 */
export function fuzzyMatch(text: string, query: string): boolean {
  const lower = text.toLowerCase()
  const starts = [...lower.matchAll(/[\p{L}\p{N}]+/gu)]
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every(
      (typed) =>
        lower.includes(typed) ||
        starts.some(
          (word) =>
            word[0][0] === typed[0] &&
            ((typed.length >= 3 && hasLetters(lower.slice(word.index, word.index + typed.length * 2), typed)) ||
              (typed.length >= 4 && startsAlmost(word[0], typed)))
        )
    )
}

/** Whether `text` has `letters` in this order. */
function hasLetters(text: string, letters: string): boolean {
  let at = -1
  for (const letter of letters) {
    at = text.indexOf(letter, at + 1)
    if (at === -1) return false
  }
  return true
}

/** Whether `word` starts with `typed`, but for one letter that is missing, extra, wrong or swapped with the next. */
function startsAlmost(word: string, typed: string): boolean {
  let i = 0
  while (i < typed.length && typed[i] === word[i]) i++
  const rest = typed.slice(i + 1)
  return (
    word.startsWith(rest, i) ||
    word.startsWith(rest, i + 1) ||
    word.startsWith(typed.slice(i), i + 1) ||
    (typed[i] === word[i + 1] && typed[i + 1] === word[i] && word.startsWith(typed.slice(i + 2), i + 2))
  )
}
