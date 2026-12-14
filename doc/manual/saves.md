# Saved Games

Pecten keeps two kinds of progress, and they are independent:

| | Game save | Save state |
| --- | --- | --- |
| What it is | The cartridge's own save memory (SRAM, Flash, or EEPROM), written when *the game* saves | A snapshot of the whole console at any moment |
| Created | Automatically, whenever the game saves | By you, from the Saves dialog or with <kbd>F2</kbd> |
| Slots | One per game | Three per game |
| Works in other emulators | Yes, as a `.sav` file | No, the format is specific to Pecten |

Both are tied to the ROM contents (its SHA-256 hash), not to the file name. Every library entry of the same ROM shares one save, and a different dump or revision of a game has its own.

Open the **Saves** dialog from the button above the game.

![The Saves dialog](./images/saves-modal.webp)

## Game saves

When a game writes its save, Pecten waits until the game has stopped writing for half a second, then stores it and shows **Game saved**. It also stores pending saves when you leave the page, switch apps, or load another ROM. The next time you start the game, its save is loaded before it boots.

The save type is detected from the ROM, and the Saves dialog names it. A game without save memory shows **This cartridge has no save memory**.

### If the save cannot be loaded

If the stored save cannot be loaded, the game does not start, and Pecten shows **Save not loaded**. What you can do depends on the problem:

| Problem | Your choices |
| --- | --- |
| The browser could not read its storage. The save may be intact. | **Try again** |
| The save is corrupt or does not fit the cartridge. | **Download save data**, if it contains any, to recover it elsewhere |

In both cases you can also choose **Cancel**, or **Start without the save**. The game then runs with empty save memory, and Pecten keeps the stored save:

- A notice above the game says **Progress is not being stored**. Pecten stores no game save, clock setting, or [automatic snapshot](#resume-where-you-left-off), so leaving the game loses your progress. [Save states](#save-states) still work.
- The first time the game saves, it pauses and Pecten asks whether to replace the stored save. Some games write a save as soon as they start, so the question can appear early.
- If you keep the old save, Pecten does not ask again. Until you leave the game, you can still replace the old save, or download the new one, in the **Saves** dialog. **Leave game?** also offers to replace it.
- Once you replace the old save, it is gone, and everything is stored as usual again.

A game without save memory starts normally, and only the status bar mentions the problem.

### The clock of a game

Some cartridges contain a clock. It shows your device's local time and keeps running while the game is closed. If you set the clock inside the game, Pecten remembers the difference from your device's time, stores it in this browser together with the game save, and shows **Clock setting saved** (or **Game saved** when the game saved as well). Each game has its own clock setting.

- Loading a save state does not change the clock setting.
- Importing a `.sav` keeps the clock setting.
- A downloaded `.sav` contains only the save memory. On another device or in another emulator, set the clock again.

## Save states

A save state restores the game exactly where you were, including the music, even in places where the game does not let you save.

- **Save** stores a state in a slot, with a screenshot and the date. Saving into a used slot replaces it.
- **Load** restores a slot. It also works while the game is paused.
- <kbd>F2</kbd> saves to slot 1 and <kbd>F4</kbd> loads slot 1, without opening the dialog.

Loading a state never changes the game save. If you load an old state and then save in-game, the in-game save is overwritten as usual.

::: warning
Save states from earlier versions of Pecten do not load after an update that changes the snapshot format. A rejected state shows the reason and leaves the running game untouched. If the [automatic snapshot](#resume-where-you-left-off) is rejected, the game starts from its in-game save. In-game saves keep working after an update, so keep important progress in one.
:::

## Resume where you left off

Whenever play stops (you leave the game, switch apps, lock the screen, or close the tab), Pecten snapshots the console automatically. The next time you start the same ROM, from the home page, the library, or by loading the file again, it continues from that snapshot instead of booting, and the status bar says **resumed where you left off**.

- The snapshot is kept apart from the three save-state slots and never replaces them.
- Pressing **Home**, the browser's back button, or the phone's back gesture while playing pauses the game and asks **Leave game?** first:
  - **Keep playing** closes the question and continues.
  - **Leave** goes home and keeps the snapshot.
  - **Leave and restart from the last in-game save** drops the snapshot, so the next start boots from the game save.
- iPhone's edge swipe and closing an installed app cannot be intercepted. The snapshot is still stored, so nothing since the last in-game save is lost.
- Importing a `.sav` drops the snapshot, so the imported save is the one the game uses.
- A snapshot older than the game save is ignored, so it never undoes progress the game already saved.

## Export a save

**Download .sav** downloads the game save as a raw `.sav` file named after the game. Use it to:

- back up your progress before clearing browser data;
- move a save to another browser or device (import it there);
- continue in another emulator.

The file is the raw save memory, the format most emulators and flash-cart tools use (mGBA, VBA-M, NanoBoyAdvance, and others).

## Import a save from another emulator

1. Load the game in Pecten.
2. Open **Saves** and click **Import .sav**.
3. Pick the `.sav` file. Pecten checks its size, then asks for confirmation.
4. Click **Replace and restart**. The game restarts so it can read the new save.

![Confirming a save import](./images/saves-import-confirm.webp)

::: danger
Importing replaces the game save. Progress since the game's last save is lost. Download the current save first if you might want it back.
:::

### Accepted sizes

The file must match the cartridge's save memory:

| Save type | File size |
| --- | --- |
| SRAM | 32,768 bytes (32 KiB) |
| Flash 512K | 65,536 bytes (64 KiB) |
| Flash 1M | 131,072 bytes (128 KiB) |
| EEPROM | 512 or 8,192 bytes |

### If the file is rejected

- **Wrong size:** some emulators add extra data to the file, such as a real-time-clock footer, or pad it to a larger size. Remove the extra bytes from the end so the file has the size above. Keep a copy of the original.
- **No save memory:** the ROM you loaded has no save chip that Pecten recognizes, so nothing can be imported.
- **Save states from other emulators** (`.ss0`, `.sgm`, `.state`, and so on) cannot be imported. Only raw `.sav` files work.

## Move to another device

1. On the old device, load the game, open **Saves**, and click **Download .sav**.
2. On the new device, load the same ROM, open **Saves**, click **Import .sav**, and pick the file.

Save states stay on the device where they were made.
