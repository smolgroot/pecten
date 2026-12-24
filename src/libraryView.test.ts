import { describe, expect, it } from 'vitest'
import { arrangeLibrary } from './libraryView'
import type { SavedGame } from './savedGames'

function game(name: string, playedAt: number | undefined, favorite?: boolean, tags?: string[]): SavedGame {
  return { id: name, name, playedAt, screenshot: '', rom: new ArrayBuffer(0), favorite, tags }
}

const games = [game('Metroid Fusion', 3), game('Aladdin', 1, true), game('Golden Sun 2', 2), game('Golden Sun 10', 4, true)]
const names = (list: SavedGame[]) => list.map((entry) => entry.name)
const all = { query: '', filter: 'all', sort: 'recent', tags: [] as string[] } as const

describe('arrangeLibrary', () => {
  it('lists favorites first, then the rest, newest first', () => {
    expect(names(arrangeLibrary(games, all, {}))).toEqual(['Golden Sun 10', 'Aladdin', 'Metroid Fusion', 'Golden Sun 2'])
  })

  it('lists games never started after the played ones, by name', () => {
    const list = [game('Beta', undefined), game('Alpha', undefined), game('Played', 1), game('Played later', 2)]
    expect(names(arrangeLibrary(list, all, {}))).toEqual(['Played later', 'Played', 'Alpha', 'Beta'])
    expect(names(arrangeLibrary(list, { ...all, sort: 'playTime' }, { Beta: 500 }))).toEqual(['Beta', 'Played later', 'Played', 'Alpha'])
  })

  it('sorts by name with numbers in natural order', () => {
    expect(names(arrangeLibrary(games, { ...all, sort: 'name' }, {}))).toEqual(['Aladdin', 'Golden Sun 10', 'Golden Sun 2', 'Metroid Fusion'])
  })

  it('sorts by play time, most played first', () => {
    const times = { 'Golden Sun 2': 500, 'Metroid Fusion': 900 }
    expect(names(arrangeLibrary(games, { ...all, sort: 'playTime' }, times))).toEqual(['Golden Sun 10', 'Aladdin', 'Metroid Fusion', 'Golden Sun 2'])
  })

  it('filters to favorites and by search text', () => {
    expect(names(arrangeLibrary(games, { ...all, filter: 'favorites' }, {}))).toEqual(['Golden Sun 10', 'Aladdin'])
    expect(names(arrangeLibrary(games, { ...all, query: '  golden ' }, {}))).toEqual(['Golden Sun 10', 'Golden Sun 2'])
  })

  describe('with tags', () => {
    const tagged = [game('Metroid Fusion', 3, false, ['Action', 'Shooter']), game('Aladdin', 1, true, ['Platformer', 'Action']), game('Golden Sun', 2, true, ['RPG']), game('Untagged', 4)]
    const arrange = (view: Partial<Parameters<typeof arrangeLibrary>[1]>) => names(arrangeLibrary(tagged, { ...all, ...view }, {}))

    it('shows only games that have every chosen tag', () => {
      expect(arrange({ tags: ['Action'] })).toEqual(['Aladdin', 'Metroid Fusion'])
      expect(arrange({ tags: ['Action', 'Shooter'] })).toEqual(['Metroid Fusion'])
      expect(arrange({ tags: ['RPG', 'Shooter'] })).toEqual([])
    })

    it('ignores case and surrounding spaces', () => {
      expect(arrange({ tags: [' rpg '] })).toEqual(['Golden Sun'])
    })

    it('combines with search, favorites, and sort', () => {
      expect(arrange({ tags: ['Action'], query: 'fusion' })).toEqual(['Metroid Fusion'])
      expect(arrange({ tags: ['Action'], filter: 'favorites' })).toEqual(['Aladdin'])
      const equal = tagged.map((entry) => ({ ...entry, favorite: false }))
      expect(names(arrangeLibrary(equal, { ...all, tags: ['Action'] }, {}))).toEqual(['Metroid Fusion', 'Aladdin'])
      expect(names(arrangeLibrary(equal, { ...all, tags: ['Action'], sort: 'name' }, {}))).toEqual(['Aladdin', 'Metroid Fusion'])
    })
  })

  it('does not reorder the input', () => {
    const copy = [...games]
    arrangeLibrary(games, all, {})
    expect(games).toEqual(copy)
  })
})
