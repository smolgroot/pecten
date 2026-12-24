# Getting Started

Pecten runs Game Boy Advance games in your browser. Everything stays on your device: ROMs, saves, and settings are stored by the browser and never uploaded.

![The Pecten home page](./images/home-desktop.webp)

## Load a game

1. Click **Load ROM** in the header or on the home page.
2. Pick a `.gba` (or `.bin`) file. Pecten does not include any games; you bring your own ROM.
3. The game opens on the play screen and is added to your library.

To add games without starting them, use [**Add ROMs**](#add-several-roms) in My Library instead.

If a file cannot be loaded, the play screen shows a diagnostic log with the file name, size, the stage that failed, and the error. Copy it into a bug report if you think the ROM should work.

::: tip
If a game stays black, the play screen shows **No video output yet** after about two seconds. The emulator is still incomplete, so some games do not boot.
:::

## The home page

The **Cartridges** cover flow lists every game in your library, last played first, followed by a few well-known titles. Covers of games that are not in your library are grey and their button reads **Insert cartridge**: it opens the file picker, because ROMs are never bundled. Covers of games in your library launch them directly.

![Cover flow on the home page](./images/home-coverflow.webp)

Scroll the covers by dragging, swiping, using the horizontal scroll wheel or trackpad, the arrow buttons, or the slider. With the cover flow focused, <kbd>←</kbd>/<kbd>→</kbd> move between covers and <kbd>Enter</kbd> launches the centred one. The covers advance on their own until you hover over or touch them.

**Recently played** shows the last three games you started.

## Your library

**My Library** in the header opens your games: every ROM you have loaded or added, shown as a grid of covers. Click a cover to play the game.

Each ROM has one entry, recognized by its contents. Loading it again, even from a file with another name, updates the entry and its name and keeps its favorite, tags, and play time. Duplicates from earlier versions of Pecten are merged when you next open it, under the name you played last.

![My Library as a grid of covers](./images/library-desktop.webp)

- The **star** on a cover makes the game a favorite. Favorites stay at the top, and the **Favorites** tab shows only them.
- **Search** by name, and **sort** by recently played, name, or most played.
- The **⋯** button under a cover opens the menu of the game. **Edit tags** changes its tags, and **Delete** removes the game after you confirm and can [erase its progress](#delete-a-game) too.
- Each game shows the **time played**, or **Not played yet** if you have never started it. The same figure appears in the game's **Details** (the side card on the play screen). It counts only while the game runs: not while paused, in a background tab, or after an error.
- The two buttons at the end of the toolbar switch between the **grid** and a compact **list**, which also shows when you last started each game. Your choice is remembered on this device.

![My Library as a list](./images/library-list.webp)

On a phone, the same controls work by touch:

![My Library on a phone](./images/library-mobile.webp)

A cover is the game's box art when Pecten finds it by the name of the ROM file. Otherwise it is a picture of your game, or its title when there is no picture yet.

The picture is updated each time the game saves or you save a state, so it shows where you left off.

### Delete a game

**Delete** in the menu of a game asks for confirmation, and you choose what happens to your progress:

- **By default, it is kept.** Only the ROM copy is deleted. If you load the same ROM again, its save, save states, and play time come back, because saves are tied to the ROM contents (see [Saved Games](./saves.md)).
- **With Also delete saves and save states**, Pecten also erases the game save, the save states, the [automatic snapshot](./saves.md#resume-where-you-left-off), and the play time. The play time stays if another game in your library has the same name.

If the game is still loaded, deleting it closes it. If something cannot be deleted, the status bar at the bottom of the page says why, and the game stays in your library so that you can try again.

::: warning
Erasing cannot be undone. The option is off each time you delete a game. [Download the save](./saves.md#export-a-save) first if you might want it back.

Close other tabs that have the same game open before you erase its saves. A game that still runs in another tab stores its save again.
:::

### Tags

Tags group your games by genre, or in your own way, such as "To finish". A game can have several, shown with it in both layouts.

- Choose **⋯**, then **Edit tags**. Click a tag to add it, and again to remove it. To make your own, type it and click **Add**.
- "rpg" and "RPG" are the same tag. A tag of your own disappears from the choices when no game uses it any more.
- The tags in use appear below the search field. Click one to show only games that have it. With several, only games that have all of them are shown.

![Editing the tags of a game](./images/library-tags.webp)

Tags work together with search, sort, and **Favorites**. If no game matches, **Show all games** clears the search and every filter.

### Several games at once

Click **Select** in the toolbar to delete or tag several games together. A click on a game then selects it instead of starting it.

- **Select all** takes every game shown, and **Select none** clears the selection. A game that you hide with a search or a filter is no longer selected, so to pick every puzzle game, filter by that tag first.
- **Add tag** adds one tag, suggested or your own, to every selected game. Their other tags stay.
- **Delete** asks once for all of them, with the same choice about your [progress](#delete-a-game).
- Click **Select** again to leave without changing anything.

If some games cannot be changed, My Library lists them with the reason and keeps them selected, so that you can try again.

### Add several ROMs

There are two ways to bring in a ROM:

| | **Load ROM** | **Add ROMs** |
| --- | --- | --- |
| Where | Header and home page | My Library |
| Files | One | Several at once |
| Starts the game | Yes, in place of the one that is open | No; a game that is open is not affected |

Games you have added but never started come after the others when you sort by recently played.

When all files are done, My Library tells how many games were added and lists every other file with the reason: it is not a valid ROM, it is already in your library, or the browser has no storage space left. A ROM that is already there keeps its name, favorite, tags, and play time. If storage runs out, the games added so far stay.

## Install as an app

On browsers that support it, Pecten offers to install itself as an app (a PWA). Installed, it opens fullscreen from your home screen and works offline.

- **Android and desktop Chrome or Edge:** click **Install** in the prompt, or use the browser's install menu.
- **iPhone and iPad:** in Safari, tap **Share**, then **Add to Home Screen**.

If you dismiss the prompt, it is not offered again for 14 days. It never appears on the play screen.

## Where your data lives

| Data | Stored in | Shared between |
| --- | --- | --- |
| ROM library, one entry per ROM | IndexedDB `gba-wasm-library` | nothing; one browser on one device |
| Game saves and save states | IndexedDB `gba-wasm-saves` | every file with the same ROM contents |
| Settings | `localStorage` | every game |
| Play time | `localStorage` | ROMs with the same name in the library |

Clearing the site data in your browser deletes all of it. Use **Download .sav** to keep a copy of important saves ([Saved Games](./saves.md#export-a-save)).

## Next steps

- [Saved Games](./saves.md): automatic saves, save states, and moving saves between emulators
- [Settings](./settings.md): game speed, shaders, sound, touch controls, haptics, and themes
- [Desktop and Mobile Play](./play-modes.md): keyboard play and the portrait and landscape touch layouts
- [Controls and Shortcuts](./controls.md): every key binding
