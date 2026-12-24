/** The genres offered for every game. */
export const SUGGESTED_TAGS = ['Platformer', 'Shooter', 'RPG', 'Action', 'Adventure', 'Puzzle', 'Racing', 'Sports', 'Fighting', 'Strategy']

type Tagged = { tags?: string[] }

/** Tags are one and the same when they differ only in case or surrounding spaces. */
const tagKey = (tag: string) => tag.trim().toLowerCase()

/** The tag of the list that is the same as `tag`, in the spelling of the list. */
export function findTag(tags: string[], tag: string) {
  return tags.find((other) => tagKey(other) === tagKey(tag))
}

/** The tags with another one, unless it is empty or already among them. */
export function withTag(tags: string[], tag: string): string[] {
  return tagKey(tag) === '' || findTag(tags, tag) !== undefined ? tags : [...tags, tag.trim()]
}

export function withoutTag(tags: string[], tag: string): string[] {
  return tags.filter((other) => tagKey(other) !== tagKey(tag))
}

/** Every tag that a game has, by name. */
export function tagsInUse(games: Tagged[]): string[] {
  return games.flatMap((game) => game.tags ?? []).reduce(withTag, [])
    .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true }))
}

/** The tags to choose from: the suggested ones, then the player's own that are in use. */
export function tagsOnOffer(games: Tagged[]): string[] {
  return tagsInUse(games).reduce(withTag, SUGGESTED_TAGS)
}
