# Memory Model

The Game Boy Advance memory map is the foundation that the CPU, DMA, and devices share. `MemoryMap` (`rust/src/memory/`) owns every region as a byte array and routes each access by address. The address-level details are in [Memory Map](../rust-core/memory-map.md).

## Regions

- BIOS: 16 KiB generated HLE image ([HLE BIOS](../rust-core/bios.md))
- EWRAM: 256 KiB external work RAM
- IWRAM: 32 KiB internal work RAM
- I/O: 1 KiB of hardware registers
- Palette: 1 KiB color table
- VRAM: 96 KiB video RAM
- OAM: 1 KiB object attribute memory
- Cartridge ROM: up to 32 MiB, in three mirrored windows
- Cartridge clock: six ROM addresses that become the clock chip's port, on cartridges that have one
- Cartridge backup: SRAM, Flash, or EEPROM save memory

## Read and write behavior

The memory abstraction exposes `read_u8`/`write_u8`, `read_u16`/`write_u16`, and `read_u32`/`write_u32`. Wide accesses align down to their width, and the CPU applies the ARM7TDMI rotation for misaligned loads. Regions mirror across their address ranges, video memory follows its 16-bit bus rules for byte stores, and ROM writes are ignored outside the clock port.

I/O registers are stored in the I/O array with their documented read and write masks, and devices react to writes: timers, DMA, the keypad, interrupts, display status, and the APU.

## Owned devices

`MemoryMap` also owns the devices that are clocked with memory: the display timing, the four timers, the four DMA channels, the APU, the cartridge backup, and the cartridge clock. CPU work advances them through `advance_video_cycles`, so a single deterministic clock drives the whole machine. The cartridge clock is the exception: it shows the date and time the host sets.

## Approximations

- The wait for video memory while the display is drawing ([Access costs](../rust-core/memory-map.md#access-costs)) is not modeled.
- The cartridge prefetch buffer is modeled, with a few assumptions ([Prefetch buffer](../rust-core/memory-map.md#prefetch-buffer)).
- Unmapped addresses read the last prefetched opcode (open bus); write-only registers still read `0`.
- BIOS read protection returns a modeled latch value, which save states include ([HLE BIOS](../rust-core/bios.md#generated-image)).
