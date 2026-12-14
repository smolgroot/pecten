# Pecten

Pecten runs Game Boy Advance games in the browser and keeps the player's progress on their device.

## Language

**Game save**:
The contents of a cartridge's own save memory, written when the game itself saves.
_Avoid_: Backup, battery save

**Stored save**:
The copy of a **game save** that Pecten keeps in the browser, one per ROM.
_Avoid_: Backup record, saved game

**Failed read**:
An attempt to load a **stored save** in which the browser could not read its storage, so it is unknown whether the save exists or is intact. Trying again may succeed.
_Avoid_: Unreadable save, missing save

**Rejected save**:
A **stored save** that was read but that Pecten cannot use, because it is corrupt or does not fit the cartridge. Trying again gives the same result.
_Avoid_: Unreadable save, failed read
