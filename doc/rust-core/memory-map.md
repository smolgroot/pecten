# Memory Map

`MemoryMap` (`rust/src/memory/`, with access costs in `access.rs`, DMA in `dma.rs`, and timers in `timers.rs`) decodes every CPU and DMA access to the GBA's memory regions, I/O registers, and cartridge.

## Regions

| Region | Size | Purpose |
| --- | --- | --- |
| BIOS | 16 KiB | generated HLE image at `0x00000000` (vectors and IRQ dispatcher; see [HLE BIOS](./bios.md)) |
| EWRAM | 256 KiB | external work RAM |
| IWRAM | 32 KiB | internal work RAM |
| VRAM | 96 KiB | video memory |
| OAM | 1 KiB | object attribute memory |
| Palette | 1 KiB | palette memory |
| I/O | 1 KiB | mapped hardware registers |
| Cartridge | loaded ROM | read-only data mapped at `0x08000000` through `0x0DFFFFFF` |

## Bus behavior

`MemoryMap` keeps each region as a contiguous byte array. EWRAM, IWRAM, palette, VRAM, and OAM mirror across their 16 MiB areas, and the VRAM aperture mirrors the final 32 KiB into `0x06018000`-`0x0601FFFF`. Halfword and word accesses align down to their width; the CPU applies the ARM7TDMI rotation for misaligned loads.

Video memory has a 16-bit bus. A byte store to palette RAM, or to background VRAM (`0x06000000`-`0x0600FFFF` in tile modes, up to `0x06013FFF` in bitmap modes 3-5), writes the byte to both halves of the halfword. Byte stores to OBJ VRAM and OAM are ignored.

Each cartridge ROM window (`0x08000000`, `0x0A000000`, `0x0C000000`) maps the loaded image at offset zero, and reads past the image return `0xFF`. Images are limited to 32 MiB. ROM writes are ignored, except at the [clock port](#cartridge-clock), and the ROM bytes are never modified. `WAITCNT` sets how long an access takes ([Cartridge timing](#cartridge-timing)).

Only code running in the BIOS reads the BIOS image; other reads return the BIOS latch, the last opcode fetched from it ([HLE BIOS](./bios.md#generated-image)). Unmapped addresses return the opcode the CPU prefetched last (open bus), as [GBATEK](https://problemkaputt.de/gbatek.htm#gbaunpredictablethings) describes. In Thumb code running from IWRAM, the half that keeps the old bus value is approximated by the halfword at `pc + 2`.

## Access costs

`MemoryMap::access_cycles` (`rust/src/memory/access.rs`) gives the cycles of one CPU access, for opcode fetches and data. The values are totals from the [GBATEK memory map](https://problemkaputt.de/gbatek.htm#gbamemorymap) and hold at mirrored addresses too:

| Region | 8-bit | 16-bit | 32-bit |
| --- | ---: | ---: | ---: |
| BIOS, IWRAM, I/O, OAM | 1 | 1 | 1 |
| Palette, VRAM | 1 | 1 | 2 |
| EWRAM | 3 | 3 | 6 |
| Unmapped addresses | 1 | 1 | 1 |
| Cartridge ROM | *A* | *A* | *A* + *S* |
| Cartridge backup | *B* | *B* | *B* |

*A*, *S*, and *B* follow `WAITCNT` ([below](#cartridge-timing)). EWRAM, palette, VRAM, and cartridge ROM have a 16-bit bus, so a word takes two accesses. [Timing](./thumb-cpu.md#timing) describes how an instruction adds up its accesses.

Approximations:
- On hardware, a CPU access to palette RAM or VRAM takes 1 cycle more while the display is drawing from that memory. Pecten never charges it.
- GBATEK gives a cost for byte accesses to backup memory only. Pecten assumes that wider ones take the same, since the 8-bit bus transfers one byte.
- The undocumented register that changes EWRAM timing has no effect.

DMA does not use these costs ([DMA](#dma)).

### Cartridge timing

An access takes 1 cycle plus the wait states that `WAITCNT` (`0x04000204`) selects ([GBATEK](https://problemkaputt.de/gbatek.htm#gbasystemcontrol)). Each ROM window has its own setting:

| Region | Non-sequential: bits | Wait states for 0, 1, 2, 3 | Sequential: bit | Wait states for 0, 1 |
| --- | --- | --- | --- | --- |
| Backup memory | 0-1 | 4, 3, 2, 8 | none | same as non-sequential |
| ROM at `0x08000000` | 2-3 | 4, 3, 2, 8 | 4 | 2, 1 |
| ROM at `0x0A000000` | 5-6 | 4, 3, 2, 8 | 7 | 4, 1 |
| ROM at `0x0C000000` | 8-9 | 4, 3, 2, 8 | 10 | 8, 1 |

In the table of costs, *B* is a backup access, *S* is a sequential ROM halfword, and *A* is a ROM halfword of the access's own kind. The second half of a word is always sequential. The first access in each 128 KiB block of ROM is always non-sequential.

The reset value is 0, so a halfword in the first window takes 5 cycles, or 3 in a burst. The register is read on every cartridge access. A write of any width therefore applies from the next access, and nothing has to be recomputed after a reset or after loading a save state.

Bit 14 turns the [prefetch buffer](#prefetch-buffer) on.

### Prefetch buffer

While `WAITCNT` bit 14 is set, the cartridge reads ahead whenever the CPU does not use its bus, and hands over those opcodes without a wait ([GBATEK](https://problemkaputt.de/gbatek.htm#gbagamepakprefetch)). The buffer (`rust/src/cpu/prefetch.rs`, driven by `bus.rs`) serves only opcode fetches from the three ROM windows. It holds up to 8 halfwords that follow the last opcode fetched. Each of its reads costs a sequential halfword at that address, priced by `access_cycles`, so the first halfword of a 128 KiB block costs a non-sequential one.

| Event | Effect |
| --- | --- |
| Fetch, opcode fully in the buffer | 1 cycle, in ARM and Thumb state. The buffer keeps reading during it. |
| Fetch, opcode not complete yet | The cycles left until its last halfword arrives. |
| Fetch from any other address, or while the buffer is stopped | A normal non-sequential fetch. The buffer then starts at the next opcode. |
| Internal cycle, or data access outside the cartridge | The buffer reads on for that many cycles. |
| Buffer full | It pauses until an opcode is taken, then starts a new read. |
| Data access to cartridge ROM | The buffer empties and stops. If the halfword being read was in its last cycle, the access takes 1 cycle more. |
| Data access to backup memory | The same, without the extra cycle. |
| Jump, exception entry, or any other write to PC | The buffer empties and stops. |
| Bit 14 cleared | The buffer empties and stops. |

DMA, halting, skipped idle loops, and BIOS services leave the buffer unchanged. Two of the rules above still apply to them: `SoftReset` writes PC, and a DMA transfer or a service can clear bit 14.

The rules apply in the order in which an instruction makes its accesses ([Timing](./thumb-cpu.md#timing)).

GBATEK describes neither the extra cycle nor what a jump does. Those rules come from the results that the [mGBA suite](./testing-strategy.md#mgba-suite) expects, and the model is as exact as its timing tests can observe.

Assumptions and approximations:
- That backup memory stops the buffer, and without an extra cycle, is an assumption. It shares the cartridge bus, but no test ROM covers it.
- DMA from or to the cartridge does not disturb the buffer, although both need the same bus ([#20](https://github.com/smolgroot/pecten/issues/20)).
- A BIOS service has no opcode fetch of its own, so the first fetch after it does not find its opcode at the start of the buffer and is non-sequential.
- Near the end of the cartridge, the buffer reads on past `0x0DFFFFFF`, at the price of backup memory. No opcode fetch uses those reads, but one in its last cycle still adds 1 cycle to a data access to ROM.
- The buffer notices bit 14 when the CPU fetches or starts an instruction. If DMA or a BIOS service clears the bit and sets it again before the next instruction, the buffer runs on.
- A read that is under way when the wait states change finishes with the old ones.

The buffer carries over between instructions, so save states include it. Loading refuses a state whose buffer no program could have produced. Open-bus values come from the CPU's pipeline, not from this buffer.

## Cartridge backup

Backup memory is mapped at `0x0E000000`-`0x0FFFFFFF` with a 64 KiB window (`rust/src/backup.rs`). The type comes from the library ID string the Nintendo SDK embeds in the ROM:

| String | Type | Size |
| --- | --- | --- |
| `SRAM_V`, `SRAM_F_V` | SRAM | 32 KiB |
| `FLASH_V`, `FLASH512_V` | Flash (reports Panasonic ID `0x1B32`) | 64 KiB |
| `FLASH1M_V` | Flash (reports Sanyo ID `0x1362`), two 64 KiB banks | 128 KiB |
| `EEPROM_V` | EEPROM, 512 bytes or 8 KiB | see below |

Flash implements the `0xAA`/`0x55` unlock sequence and these commands: ID mode, chip erase, 4 KiB sector erase, byte program (which can only clear bits), and bank select. Commands complete instantly. The backup bus is 8 bits wide: halfword and word reads repeat the addressed byte, and wide writes store only the addressed byte lane. Absent backup reads `0xFF`. `Backup::take_dirty` reports changes so the browser can persist them (see [WASM Boundary](../architecture/wasm-boundary.md)).

EEPROM is accessed bit-serially through DMA3: one bit per halfword in `0x0D000000`-`0x0DFFFFFF`, or only the top 256 bytes of that range for ROMs larger than 16 MiB. A read request is `11` + address + stop bit, followed by a 68-unit read: 4 ignored bits and the 64-bit block, most significant bit first. A write is `10` + address + 64 data bits + stop bit. The address width cannot be read from the cartridge, so it comes from the length of the first DMA request: 9 or 73 units means 6 bits (512 bytes), and 17 or 81 units means 14 bits (8 KiB). Saved data of either size also sets it. Writes complete instantly, and an idle EEPROM reads `1` (ready).

## Cartridge clock

A ROM that contains the SDK library string `SIIRTC_V` gets a Seiko S-3511A clock chip (`rust/src/clock_chip.rs`). Other cartridges have no port, and these addresses stay plain ROM. The port has three 16-bit registers, at the same ROM offset in all three windows:

| Address | Register | Bits |
| --- | --- | --- |
| `0x080000C4` | data | 0: serial clock (SCK), 1: serial data (SIO), 2: chip select (CS), 3: not connected |
| `0x080000C6` | direction | 0-3: 1 when the game drives the line |
| `0x080000C8` | control | 0: read enable |

Writes always reach the registers. While read enable is off, reads return the ROM contents; while it is on, unused bits read `0`. Halfword, word, and DMA accesses work alike. Byte stores are ignored, as GBATEK describes. GBATEK leaves open whether that holds outside DS mode.

A transfer starts when CS rises and is abandoned when CS falls. The chip takes a bit on each rising SCK edge and puts one out on each falling edge. The command comes first: `0110`, three command bits, and a read bit. Parameter bytes follow, least significant bit first.

| Command bits | Register | Bytes |
| --- | --- | ---: |
| `000` | reset: clears the status register and sets 2000-01-01 00:00:00, day of the week 0, for either value of the read bit | 0 |
| `001` | status (control in GBATEK): bit 6 selects 24-hour mode; bits 1, 3, and 5 are stored | 1 |
| `010` | year, month, day, day of the week, hour, minute, second | 7 |
| `011` | hour, minute, second | 3 |

Dates and times are BCD, for the years 2000-2099. The day of the week counts from Sunday as 0 until a game writes another one; the chip counts it apart from the date and leaves its meaning to the game. Hour bit 7 is set from noon in both modes, and 12-hour mode counts 0-11. Date and time reads are latched when the command ends, so one transfer shows one moment. The status register starts as `0x40`: 24-hour mode and no power failure, so games find a clock with a working battery. The other commands (alarms and test mode) do nothing and read as ones, like any bits past the end of a register. The chip's interrupt output is not modeled.

The chip shows the local time the host last passed to `GbaCore::set_local_time` plus an offset in whole seconds ([WASM Boundary](../architecture/wasm-boundary.md)). Writing the date or time, or resetting the chip, changes only the offset, so the clock runs on from the written value as the host time advances. A write takes effect with the last bit of its last byte; a shorter transfer changes nothing. A day of the week that does not match the date is kept by adding whole 100-year calendars to the offset: each one shows the same date, one weekday earlier.

Written data that does not exist is corrected as the data sheet's table 3 says: an invalid month or day becomes 1, any other invalid field 0, and a day past the end of its month the first of the next month. Unused register bits are ignored, as is the PM flag in 24-hour mode. The chip corrects an invalid second one second after the write, with a carry into the minute. Pecten shows 59 for that second, where the data sheet does not say what is read.

References: the [S-3511A data sheet](https://static.datasheets.com/doc/6933194-ablic-s-3511aefs-ds.pdf) for the protocol and registers, and GBATEK for the [port](https://problemkaputt.de/gbatek.htm#gbacartioportgpio) and [how the chip is wired to it](https://problemkaputt.de/gbatek.htm#gbacartrealtimeclockrtc).

## I/O registers

The I/O window is `0x04000000`-`0x040003FF`.

- **Display:** `DISPCNT` masks reserved bit 3. `DISPSTAT` exposes VBlank (lines 160-226), HBlank (from cycle 1,006 of each 1,232-cycle line), and VCount-match status, and requests enabled VBlank/HBlank/VCount interrupts. `VCOUNT` is read-only. A frame is 228 lines.
- **Interrupts:** `IE`, `IF` (write-one-to-clear), `IME`, and `WAITCNT` have their writable masks.
- **Keypad:** `KEYINPUT` exposes ten active-low buttons driven by `set_pressed_keys`. `KEYCNT` implements OR/AND interrupt conditions.
- **Timers 0-3:** reload/counter, 1/64/256/1024 prescalers, cascade, and overflow interrupts.
- **DMA 0-3:** see below.
- **Reset groups:** `reset_io_groups` clears the `RegisterRamReset` groups independently: serial (`0x120`-`0x15F`), sound (`0x060`-`0x0AF`), and all other registers. Resetting the last group restores the BG2/BG3 identity affine parameters left by the BIOS.
- **Other registers:** all other writes are stored for the devices that consume them. `BGxCNT`, `WININ`/`WINOUT`, `BLDCNT`, `BLDALPHA`, the DMA control halfwords, and `POSTFLG` read back through their documented masks. Write-only and unimplemented registers read `0`, which is an approximation rather than open-bus emulation.

## mGBA debug log

The registers at `0x04FFF600`-`0x04FFF7FF` (message buffer, flags, enable) exist only in mGBA, and test ROMs use them to report results. `MemoryMap::set_debug_log_enabled` turns the device on for a test harness; it is off by default, the browser build never enables it, and while it is off those addresses are unmapped open bus like any other. When it is on, a ROM still has to write `0xC0DE` to `0x04FFF780` and read back `0x1DEA` before the buffer and flags respond. Writing `0x04FFF700` with bit 8 set emits the NUL-terminated buffer as a line at level `value & 7`, which `take_debug_log` hands to the host. The buffer is left unchanged by a flush. At most 4,096 undrained lines are kept (the oldest are dropped). Load a new ROM and the handshake and lines reset; the device state is not part of a save state. See [Testing Strategy](./testing-strategy.md#mgba-suite).

## DMA

Enabling a channel latches its source, destination, and count (`0` means `0x4000` units, or `0x10000` for DMA3). Immediate transfers start at once. VBlank transfers start when the display enters VBlank, and HBlank transfers start on HBlanks of visible lines only. A transfer runs to completion before the CPU's next step, and the lowest channel has priority. Destination and source address control (increment, decrement, fixed, increment/reload), 16/32-bit units, repeat, end-of-transfer interrupts, and clearing the enable bit when a non-repeating transfer finishes are modeled. GamePak sources always increment. Each transfer costs 2 cycles plus 2 per unit. DMA1 and DMA2 with special timing (start timing 3) serve the sound FIFOs ([Audio](./apu.md)). Video capture (DMA3 special timing) and Game Pak DRQ are not modeled, and those transfers never start.

## Clock

CPU work advances display state, timers, and DMA triggers through `MemoryMap::advance_video_cycles`. `vblanks_started` counts VBlank entries and defines frame boundaries. `cycles_until_next_event` returns the distance to the next HBlank, line start, or timer overflow, which lets a halted CPU or an idle loop skip time without moving an interrupt. `take_volatile_read` reports reads of registers that change between those events (timer counters, `SOUNDCNT_X`, and the clock port), so polling loops on them are never skipped.

## Validation

Rust unit tests cover region mirrors and boundaries, aligned and unaligned accesses, video byte-store rules, stored I/O masks, display status and interrupts, timers, keypad conditions, DMA (immediate, fixed/decrementing addresses, repeating HBlank with destination reload, VBlank lines excluded), frame counting, and next-event calculation. The `memory.gba` suite from jsmolka/gba-tests checks mirrors and video byte stores.
