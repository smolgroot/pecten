mod apu;
mod backup;
mod bios;
mod boot_intro;
mod boot_logo;
mod cartridge;
mod clock_chip;
mod cpu;
mod gpu;
mod memory;
mod state;

pub use apu::SAMPLE_RATE as AUDIO_SAMPLE_RATE;
pub use backup::{BackupKind, BackupSizeMismatch};
pub use cartridge::{CartridgeError, CartridgeHeader, MAX_ROM_SIZE};
pub use cpu::{CpuError, ExecutionState, MAX_FRAME_INSTRUCTIONS, ROM_BASE, ThumbCpu};
pub use gpu::{GpuCore, SCREEN_HEIGHT, SCREEN_WIDTH};
pub use memory::{
    CYCLES_PER_FRAME, CYCLES_PER_SCANLINE, DISPCNT_ADDR, DISPSTAT_ADDR, DMA0_ADDR, DebugLogLine,
    HBLANK_START_CYCLE, IE_ADDR, IF_ADDR, IME_ADDR, KEYCNT_ADDR, KEYINPUT_ADDR, MemoryMap,
    SCANLINES_PER_FRAME, TIMER0_ADDR, VCOUNT_ADDR, VISIBLE_SCANLINES, WAITCNT_ADDR,
};
pub use state::StateError;

use boot_intro::BootIntro;
use state::{State, StateReader, StateWriter};
use std::fmt;
use wasm_bindgen::prelude::*;

const STATE_MAGIC: &[u8; 8] = b"GBAWSTAT";
/// Bump when the serialized layout changes; older states are then rejected, not misread.
const STATE_VERSION: u32 = 3;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum GbaError {
    Cartridge(CartridgeError),
    Cpu(CpuError),
}

impl fmt::Display for GbaError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Cartridge(error) => error.fmt(formatter),
            Self::Cpu(error) => error.fmt(formatter),
        }
    }
}

impl From<CartridgeError> for GbaError {
    fn from(error: CartridgeError) -> Self {
        Self::Cartridge(error)
    }
}

impl From<CpuError> for GbaError {
    fn from(error: CpuError) -> Self {
        Self::Cpu(error)
    }
}

/// A debugger access outside the memory it may touch.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MemoryAccessError {
    pub region: &'static str,
    pub addr: u32,
    pub len: usize,
}

impl fmt::Display for MemoryAccessError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "{} bytes at 0x{:08x} are not all in {}", self.len, self.addr, self.region)
    }
}

const EWRAM_BASE: u32 = 0x0200_0000;
const IWRAM_BASE: u32 = 0x0300_0000;
const IWRAM_LAST: u32 = 0x0300_7FFF;

/// Bytes of each part of `read_video`, in order.
pub const VIDEO_PALETTE: usize = 0x400;
pub const VIDEO_VRAM: usize = 0x1_8000;
pub const VIDEO_OAM: usize = 0x400;
/// The display registers, 0x04000000 to 0x04000055 (BLDY), rounded up to 0x60.
pub const VIDEO_IO: usize = 0x60;
pub const VIDEO_SIZE: usize = VIDEO_PALETTE + VIDEO_VRAM + VIDEO_OAM + VIDEO_IO;

#[derive(Debug, Clone)]
pub struct GbaCore {
    pub memory: MemoryMap,
    pub gpu: GpuCore,
    pub cpu: ThumbCpu,
    /// Set while the HLE BIOS boot animation plays; the cartridge has not started yet.
    boot_intro: Option<BootIntro>,
}

impl GbaCore {
    pub fn new() -> Self {
        Self {
            memory: MemoryMap::new(),
            gpu: GpuCore::new(),
            cpu: ThumbCpu::new(ROM_BASE),
            boot_intro: None,
        }
    }

    pub fn read_u8(&self, addr: u32) -> u8 {
        self.memory.read_u8(addr)
    }

    pub fn write_u8(&mut self, addr: u32, value: u8) {
        self.memory.write_u8(addr, value)
    }

    pub fn set_pressed_keys(&mut self, pressed: u16) {
        self.memory.set_pressed_keys(pressed);
    }

    /// Sets the time the cartridge clock shows: the player's local date and time as seconds
    /// since 1970-01-01 00:00:00 in that same local time. It stands still until the next call,
    /// because the core never reads a system clock.
    pub fn set_local_time(&mut self, seconds: i64) {
        self.memory.clock_chip.set_local_time(seconds);
    }

    /// Whole seconds from the host's local time to the time the cartridge clock shows. It
    /// changes when a game sets the clock, and belongs to the game's save: save states leave
    /// it out.
    pub fn clock_offset(&self) -> i64 {
        self.memory.clock_chip.offset()
    }

    /// Restores an offset previously returned by `clock_offset` for the same cartridge.
    pub fn load_clock_offset(&mut self, seconds: i64) {
        self.memory.clock_chip.load_offset(seconds);
    }

    /// True when a game changed the clock offset since the last call.
    pub fn take_clock_offset_dirty(&mut self) -> bool {
        self.memory.clock_chip.take_offset_dirty()
    }

    /// Turns the mGBA debug-log registers on, for test harnesses and debuggers (off by
    /// default).
    pub fn set_debug_log_enabled(&mut self, enabled: bool) {
        self.memory.set_debug_log_enabled(enabled);
    }

    /// Removes and returns the debug-log lines the ROM has emitted since the last call.
    pub fn take_debug_log(&mut self) -> Vec<DebugLogLine> {
        self.memory.take_debug_log()
    }

    pub fn advance_video_cycles(&mut self, cycles: u32) {
        self.memory.advance_video_cycles(cycles);
    }

    pub fn load_rom(&mut self, rom: &[u8]) -> Result<(), GbaError> {
        CartridgeHeader::parse(rom)?;
        self.memory.load_cartridge(rom);
        self.memory.reset_io_registers();
        self.memory.reset_debug_log();
        self.memory.reset_video_clock();
        self.cpu = ThumbCpu::boot_hle();
        self.boot_intro = None;
        Ok(())
    }

    /// Plays the boot animation before the cartridge starts. Call right after `load_rom`
    /// (backup data may be loaded in between): the animation ends by restoring the
    /// post-BIOS state that `load_rom` set up.
    pub fn start_boot_intro(&mut self) {
        self.boot_intro = Some(BootIntro::new());
    }

    pub fn boot_intro_active(&self) -> bool {
        self.boot_intro.is_some()
    }

    /// Clears what the animation drew and restores the state `load_rom` leaves, so the game
    /// starts exactly as it would without the animation.
    fn finish_boot_intro(&mut self) {
        self.boot_intro = None;
        self.memory.palette.fill(0);
        self.memory.vram.fill(0);
        self.memory.oam.fill(0);
        self.memory.reset_io_registers();
        self.memory.reset_video_clock();
        self.gpu = GpuCore::new();
    }

    /// Draws one frame of the boot animation, or returns `None` once it has ended.
    fn step_boot_intro(&mut self) -> Option<Vec<u8>> {
        let intro = self.boot_intro.as_mut()?;
        if !intro.draw_next_frame(&mut self.memory) {
            self.finish_boot_intro();
            return None;
        }
        // Emulated time passes (the sound hardware outputs silence) but the CPU does not run.
        self.memory.advance_video_cycles(CYCLES_PER_FRAME);
        self.gpu.render(&self.memory);
        Some(self.gpu.framebuffer.clone())
    }

    pub fn step_frame(&mut self) -> Result<Vec<u8>, GbaError> {
        if self.memory.cartridge.is_empty() {
            return Err(CpuError::EmptyCartridge.into());
        }
        if let Some(frame) = self.step_boot_intro() {
            return Ok(frame);
        }

        // A frame ends when the display enters VBlank, after all 160 visible lines.
        let frame = self.memory.vblanks_started();
        let mut next_line = 0;
        for _ in 0..MAX_FRAME_INSTRUCTIONS {
            self.cpu
                .step_with_cycles(&mut self.memory)
                .map_err(GbaError::Cpu)?;
            let entered_vblank = self.memory.vblanks_started() != frame;
            self.render_finished_lines(&mut next_line, entered_vblank);
            if entered_vblank {
                return Ok(self.gpu.framebuffer.clone());
            }
        }

        Err(CpuError::InstructionBudgetExceeded {
            limit: MAX_FRAME_INSTRUCTIONS,
        }
        .into())
    }

    /// Renders each visible line once its HBlank has begun, so mid-frame register changes
    /// (raster effects) appear on the lines they affect. `flush` renders any remaining lines.
    fn render_finished_lines(&mut self, next_line: &mut usize, flush: bool) {
        let cycle = self.memory.frame_cycle();
        let in_visible_lines = cycle < VISIBLE_SCANLINES * CYCLES_PER_SCANLINE;
        while *next_line < SCREEN_HEIGHT {
            let line_finished =
                cycle >= *next_line as u32 * CYCLES_PER_SCANLINE + HBLANK_START_CYCLE;
            let ready = flush || (in_visible_lines && line_finished);
            if !ready {
                break;
            }
            let reference_writes = self.memory.take_affine_reference_writes();
            self.gpu
                .render_scanline(&self.memory, *next_line, reference_writes);
            *next_line += 1;
        }
    }

    /// Snapshots the whole machine except the ROM, the BIOS image, held keys, the contents of
    /// the cartridge save memory, and the clock offset.
    /// A state saved during the boot animation is the state the cartridge starts from.
    pub fn save_state(&self) -> Vec<u8> {
        if self.boot_intro.is_some() {
            let mut started = self.clone();
            started.finish_boot_intro();
            return started.save_state();
        }
        let mut writer = StateWriter::new();
        writer.write_bytes(STATE_MAGIC);
        STATE_VERSION.save(&mut writer);
        state::fingerprint(&self.memory.cartridge).save(&mut writer);
        self.cpu.save(&mut writer);
        self.memory.save(&mut writer);
        self.gpu.save(&mut writer);
        writer.finish()
    }

    /// Restores a state from `save_state` for the loaded cartridge. On any error the core is
    /// left unchanged.
    pub fn load_state(&mut self, data: &[u8]) -> Result<(), StateError> {
        let mut reader = StateReader::new(data);
        if reader.read_bytes(STATE_MAGIC.len()).ok() != Some(STATE_MAGIC.as_slice()) {
            return Err(StateError::NotAState);
        }
        let mut version = 0u32;
        version.load(&mut reader)?;
        if version != STATE_VERSION {
            return Err(StateError::UnsupportedVersion {
                found: version,
                supported: STATE_VERSION,
            });
        }
        let mut fingerprint = 0u64;
        fingerprint.load(&mut reader)?;
        if fingerprint != state::fingerprint(&self.memory.cartridge) {
            return Err(StateError::DifferentCartridge);
        }

        let mut restored = self.clone();
        restored.cpu.load(&mut reader)?;
        restored.memory.load(&mut reader)?;
        restored.gpu.load(&mut reader)?;
        if !reader.is_finished() {
            return Err(StateError::Invalid("trailing data"));
        }
        restored.boot_intro = None;
        restored.cpu.clear_idle_loop();
        restored.memory.apu.take_samples();
        *self = restored;
        Ok(())
    }

    /// Reads work RAM (EWRAM or IWRAM) for a debugger: `len` bytes from `addr`, which
    /// must all be in one of the two. Mirrors are not followed.
    pub fn read_ram(&self, addr: u32, len: usize) -> Result<Vec<u8>, MemoryAccessError> {
        let (ram, start) = self.ram_range(addr, len)?;
        Ok(ram[start..start + len].to_vec())
    }

    /// Writes work RAM (EWRAM or IWRAM) for a debugger, as `read_ram` addresses it.
    pub fn write_ram(&mut self, addr: u32, data: &[u8]) -> Result<(), MemoryAccessError> {
        let start = self.ram_range(addr, data.len())?.1;
        let ram = if addr < IWRAM_BASE { &mut self.memory.ewram } else { &mut self.memory.iwram };
        ram[start..start + data.len()].copy_from_slice(data);
        // A parked idle loop may be waiting on the bytes just written.
        self.cpu.clear_idle_loop();
        Ok(())
    }

    /// Replaces bytes of the loaded cartridge at a ROM offset, for tools that change a
    /// game's data while it runs. The ROM keeps its size.
    pub fn patch_rom(&mut self, offset: usize, data: &[u8]) -> Result<(), MemoryAccessError> {
        let rom = &mut self.memory.cartridge;
        let end = offset.checked_add(data.len()).filter(|&end| end <= rom.len());
        let Some(end) = end else {
            return Err(MemoryAccessError { region: "ROM", addr: offset as u32, len: data.len() });
        };
        rom[offset..end].copy_from_slice(data);
        self.cpu.clear_idle_loop();
        Ok(())
    }

    /// Video memory for a debugger, in one copy: palette RAM (`VIDEO_PALETTE`),
    /// VRAM (`VIDEO_VRAM`), OAM (`VIDEO_OAM`) and the display registers from
    /// DISPCNT to BLDY (`VIDEO_IO`), in that order. Reading it changes nothing.
    pub fn read_video(&self) -> Vec<u8> {
        let memory = &self.memory;
        let mut out = Vec::with_capacity(VIDEO_SIZE);
        out.extend_from_slice(&memory.palette);
        out.extend_from_slice(&memory.vram);
        out.extend_from_slice(&memory.oam);
        out.extend_from_slice(&memory.io[..VIDEO_IO]);
        out
    }

    fn ram_range(&self, addr: u32, len: usize) -> Result<(&[u8], usize), MemoryAccessError> {
        let (ram, base) = match addr {
            EWRAM_BASE..IWRAM_BASE => (&self.memory.ewram, EWRAM_BASE),
            IWRAM_BASE..=IWRAM_LAST => (&self.memory.iwram, IWRAM_BASE),
            _ => return Err(MemoryAccessError { region: "work RAM", addr, len }),
        };
        let start = (addr - base) as usize;
        if start.checked_add(len).is_none_or(|end| end > ram.len()) {
            return Err(MemoryAccessError { region: "work RAM", addr, len });
        }
        Ok((ram, start))
    }

    pub fn render_frame(&mut self) -> Vec<u8> {
        self.gpu.render(&self.memory);
        self.gpu.framebuffer.clone()
    }

    pub fn run_thumb_rom(&mut self, rom: &[u8], steps: u32) -> Result<Vec<u8>, CpuError> {
        self.memory.load_cartridge(rom);
        self.cpu = ThumbCpu::new(ROM_BASE);
        self.cpu.run_steps(&mut self.memory, steps)?;
        Ok(self.render_frame())
    }

    pub fn run_rom(&mut self, rom: &[u8], steps: u32) -> Result<Vec<u8>, GbaError> {
        self.load_rom(rom)?;
        self.cpu.run_steps(&mut self.memory, steps)?;
        Ok(self.render_frame())
    }
}

impl Default for GbaCore {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn debugger_reads_and_writes_work_ram_and_refuses_other_memory() {
        let mut core = GbaCore::new();
        core.write_ram(0x0200_0010, &[1, 2, 3]).unwrap();
        core.write_ram(0x0300_7FFE, &[4, 5]).unwrap();
        assert_eq!(core.read_ram(0x0200_0010, 3).unwrap(), [1, 2, 3]);
        assert_eq!(core.read_u8(0x0200_0011), 2, "the game sees the write");
        assert_eq!(core.read_ram(0x0300_7FFE, 2).unwrap(), [4, 5]);
        assert!(core.read_ram(0x0300_7FFF, 2).is_err(), "runs past the end of IWRAM");
        assert!(core.read_ram(0x0203_FFFF, 2).is_err(), "runs past the end of EWRAM");
        assert!(core.read_ram(0x0204_0000, 1).is_err(), "mirrors are not followed");
        let error = core.write_ram(0x0600_0000, &[0]).unwrap_err();
        assert_eq!(error.to_string(), "1 bytes at 0x06000000 are not all in work RAM");
    }

    #[test]
    fn debugger_reads_video_memory_in_one_copy() {
        let mut core = GbaCore::new();
        core.memory.write_u16(0x0500_0002, 0x7C1F);
        core.memory.write_u16(0x0601_7FFE, 0xBEEF);
        core.memory.write_u16(0x0700_0004, 0x1234);
        core.memory.write_u16(memory::DISPCNT_ADDR, 0x1140);
        core.memory.write_u16(0x0400_0010, 0x0123);
        let video = core.read_video();
        assert_eq!(video.len(), VIDEO_SIZE);
        assert_eq!(&video[2..4], &[0x1F, 0x7C], "palette first");
        let vram = VIDEO_PALETTE;
        assert_eq!(&video[vram + VIDEO_VRAM - 2..vram + VIDEO_VRAM], &[0xEF, 0xBE], "then VRAM");
        let oam = vram + VIDEO_VRAM;
        assert_eq!(&video[oam + 4..oam + 6], &[0x34, 0x12], "then OAM");
        let io = oam + VIDEO_OAM;
        assert_eq!(&video[io..io + 2], &[0x40, 0x11], "then DISPCNT");
        assert_eq!(&video[io + 0x10..io + 0x12], &[0x23, 0x01], "and the BG0 scroll");
    }

    #[test]
    fn debugger_patches_the_running_cartridge() {
        let mut core = GbaCore::new();
        let rom = cartridge::synthetic_rom(*b"PTCH", [0xFE, 0xFF, 0xFF, 0xEA]);
        core.load_rom(&rom).unwrap();
        core.patch_rom(0xC0, &[0xAA, 0xBB]).unwrap();
        assert_eq!(core.read_u8(0x0800_00C0), 0xAA);
        assert_eq!(core.read_u8(0x0800_00C1), 0xBB);
        assert_eq!(core.memory.cartridge.len(), rom.len(), "the ROM keeps its size");
        assert!(core.patch_rom(rom.len() - 1, &[0, 0]).is_err());
    }

    #[test]
    fn memory_map_reads_and_writes_ewram() {
        let mut core = GbaCore::new();
        core.write_u8(0x0200_0000, 0xAB);

        assert_eq!(core.read_u8(0x0200_0000), 0xAB);
    }

    #[test]
    fn gpu_can_clear_and_draw_pixels() {
        let mut core = GbaCore::new();

        core.gpu.clear();
        core.gpu.set_pixel(10, 20, [255, 0, 0, 255]);

        assert_eq!(core.gpu.framebuffer[(20 * SCREEN_WIDTH + 10) * 4], 255);
        assert_eq!(core.gpu.framebuffer[(20 * SCREEN_WIDTH + 10) * 4 + 1], 0);
        assert_eq!(core.gpu.framebuffer[(20 * SCREEN_WIDTH + 10) * 4 + 2], 0);
        assert_eq!(core.gpu.framebuffer[(20 * SCREEN_WIDTH + 10) * 4 + 3], 255);
    }

    #[test]
    fn thumb_rom_writes_vram_and_produces_a_mode3_frame() {
        let rom = [
            0x01, 0x48, 0x1F, 0x21, 0x01, 0x60, 0xFE, 0xE7, 0x00, 0x00, 0x00, 0x06,
        ];
        let mut core = GbaCore::new();
        core.memory.write_u16(memory::DISPCNT_ADDR, 0x0403);

        let frame = core.run_thumb_rom(&rom, 3).unwrap();

        assert_eq!(&frame[0..4], &[255, 0, 0, 255]);
        assert_eq!(&frame[4..8], &[0, 0, 0, 255]);
    }

    fn generated_arm_mode3_startup_fixture() -> Vec<u8> {
        let mut rom = cartridge::synthetic_rom(*b"FIXT", [0x2E, 0x00, 0x00, 0xEA]);
        let startup: [u32; 8] = [
            0xE3A0_0406, // MOV r0, #0x06000000
            0xE3A0_101F, // MOV r1, #0x1F
            0xE580_1000, // STR r1, [r0]
            0xE3A0_2404, // MOV r2, #0x04000000
            0xE3A0_3003, // MOV r3, #3
            0xE383_3B01, // ORR r3, r3, #0x400 (BG2 enable)
            0xE1C2_30B0, // STRH r3, [r2]
            0xEAFF_FFFE, // B .
        ];
        rom.resize(0xC0 + startup.len() * 4, 0);
        for (index, instruction) in startup.iter().enumerate() {
            let offset = 0xC0 + index * 4;
            rom[offset..offset + 4].copy_from_slice(&instruction.to_le_bytes());
        }
        rom
    }

    #[test]
    fn generated_arm_startup_fixture_enables_mode3_and_reaches_a_known_frame() {
        let mut core = GbaCore::new();

        let frame = core
            .run_rom(&generated_arm_mode3_startup_fixture(), 8)
            .unwrap();

        assert_eq!(core.memory.read_u16(memory::DISPCNT_ADDR), 0x0403);
        assert_eq!(core.cpu.registers[15], ROM_BASE + 0xDC);
        assert_eq!(&frame[0..4], &[255, 0, 0, 255]);
    }

    #[test]
    fn arm_entry_rom_branches_and_executes_in_hle_boot_mode() {
        let mut rom = cartridge::synthetic_rom(*b"TEST", [0x2E, 0x00, 0x00, 0xEA]);
        rom[0xC0..0xC4].copy_from_slice(&[0x2A, 0x00, 0xA0, 0xE3]);
        let mut core = GbaCore::new();

        core.run_rom(&rom, 2).unwrap();

        assert_eq!(core.cpu.registers[0], 42);
        assert_eq!(core.cpu.registers[15], ROM_BASE + 0xC4);
        assert!(!core.cpu.is_thumb());
    }

    #[test]
    fn step_frame_returns_at_each_vblank_start() {
        let rom = cartridge::synthetic_rom(*b"IDLE", [0xFE, 0xFF, 0xFF, 0xEA]); // B .
        let mut core = GbaCore::new();
        core.load_rom(&rom).unwrap();

        for frame in 1..=3 {
            core.step_frame().unwrap();
            assert_eq!(core.memory.vblanks_started(), frame);
            assert_eq!(core.memory.read_u16(VCOUNT_ADDR), VISIBLE_SCANLINES as u16);
            assert_ne!(core.memory.read_u16(DISPSTAT_ADDR) & 1, 0);
        }
    }

    #[test]
    fn step_frame_renders_each_line_with_the_state_at_its_hblank() {
        let rom = cartridge::synthetic_rom(*b"RAST", [0xFE, 0xFF, 0xFF, 0xEA]); // B .
        let mut core = GbaCore::new();
        core.load_rom(&rom).unwrap();
        core.step_frame().unwrap();

        // During VBlank, start a repeating HBlank DMA that copies one color per line from an
        // EWRAM table into the backdrop (palette entry 0), a common raster effect.
        let table_color = |entry: u32| (entry * 0x0123 + 0x0101) as u16 & 0x7FFF;
        for entry in 0..VISIBLE_SCANLINES {
            core.memory
                .write_u16(0x0200_0000 + entry * 2, table_color(entry));
        }
        core.memory.write_u16(0x0500_0000, 0x7FFF);
        core.memory.write_u32(DMA0_ADDR, 0x0200_0000);
        core.memory.write_u32(DMA0_ADDR + 4, 0x0500_0000);
        core.memory.write_u16(DMA0_ADDR + 8, 1);
        // Enable, HBlank timing, repeat, fixed destination.
        core.memory
            .write_u16(DMA0_ADDR + 10, (1 << 15) | (2 << 12) | (1 << 9) | (2 << 5));
        let frame = core.step_frame().unwrap();

        let rgb = |color: u16| {
            let expand = |channel: u16| ((channel & 0x1F) << 3 | (channel & 0x1F) >> 2) as u8;
            [expand(color), expand(color >> 5), expand(color >> 10)]
        };
        let line_color = |line: usize| &frame[line * SCREEN_WIDTH * 4..][..3];
        assert_eq!(
            line_color(0),
            rgb(0x7FFF),
            "line 0 renders before the first HBlank DMA"
        );
        for line in 1..SCREEN_HEIGHT {
            assert_eq!(
                line_color(line),
                rgb(table_color(line as u32 - 1)),
                "line {line}"
            );
        }
    }

    /// Builds a cartridge whose entry branches to `program` (ARM, at 0xC0) followed by
    /// `handler` (ARM, installed as the IRQ handler when `install_handler` is set).
    fn arm_rom(program: &[u32], handler: &[u32]) -> (Vec<u8>, u32) {
        let mut rom = cartridge::synthetic_rom(*b"LOOP", [0x2E, 0x00, 0x00, 0xEA]);
        rom.resize(0xC0, 0);
        for word in program {
            rom.extend(word.to_le_bytes());
        }
        let handler_address = ROM_BASE + rom.len() as u32;
        for word in handler {
            rom.extend(word.to_le_bytes());
        }
        (rom, handler_address)
    }

    #[test]
    fn idle_loop_is_skipped_but_exits_when_the_irq_handler_sets_its_flag() {
        let (rom, handler) = arm_rom(
            &[
                0xE3A0_2403, // MOV r2, #0x03000000          (flag address)
                0xE592_1000, // loop: LDR r1, [r2]
                0xE351_0000, // CMP r1, #0
                0x0AFF_FFFC, // BEQ loop
                0xE3A0_002A, // MOV r0, #42
                0xEAFF_FFFE, // B .
            ],
            &[
                0xE3A0_3403, // MOV r3, #0x03000000
                0xE3A0_1001, // MOV r1, #1
                0xE583_1000, // STR r1, [r3]                 (set the flag)
                0xE3A0_3301, // MOV r3, #0x04000000
                0xE283_3C02, // ADD r3, r3, #0x200
                0xE1C3_10B2, // STRH r1, [r3, #2]            (acknowledge VBlank)
                0xE12F_FF1E, // BX lr
            ],
        );
        let mut core = GbaCore::new();
        core.load_rom(&rom).unwrap();
        core.memory.write_u32(0x0300_7FFC, handler);
        core.memory.write_u16(DISPSTAT_ADDR, 1 << 3);
        core.memory.write_u16(IE_ADDR, 1);
        core.memory.write_u16(IME_ADDR, 1);

        let mut steps = 0;
        while core.cpu.registers[0] != 42 {
            core.cpu.step(&mut core.memory).unwrap();
            steps += 1;
            assert!(steps < 5_000, "the idle loop was not skipped");
        }

        assert_eq!(core.memory.vblanks_started(), 1);
        let vblank_start = VISIBLE_SCANLINES * CYCLES_PER_SCANLINE;
        // About 25 ARM instructions run from the BIOS dispatcher, the handler, and the rest of the
        // loop, and each fetch from the cartridge takes 6 or 8 cycles.
        let late = core.memory.frame_cycle() - vblank_start;
        assert!(
            late < 200,
            "the loop exits right after the VBlank interrupt, not {late} cycles later"
        );
    }

    #[test]
    fn countdown_loop_is_executed_instruction_by_instruction() {
        let (rom, _) = arm_rom(
            &[
                0xE3A0_0FFA, // MOV r0, #1000
                0xE250_0001, // loop: SUBS r0, r0, #1
                0x1AFF_FFFD, // BNE loop
                0xEAFF_FFFE, // B .
            ],
            &[],
        );
        let mut core = GbaCore::new();
        core.load_rom(&rom).unwrap();

        // Entry branch and MOV, then 998 SUBS/BNE pairs and one more SUBS: 999 decrements.
        core.cpu
            .run_steps(&mut core.memory, 2 + 998 * 2 + 1)
            .unwrap();
        assert_eq!(core.cpu.registers[0], 1);
        core.cpu.run_steps(&mut core.memory, 2).unwrap();
        assert_eq!(core.cpu.registers[0], 0);
    }

    #[test]
    fn loop_polling_a_timer_counter_is_not_fast_forwarded_past_its_value() {
        let (rom, _) = arm_rom(
            &[
                0xE3A0_3301, // MOV r3, #0x04000000
                0xE283_3C01, // ADD r3, r3, #0x100           (TM0CNT_L)
                0xE1D3_10B0, // loop: LDRH r1, [r3]
                0xE351_0002, // CMP r1, #2
                0x3AFF_FFFC, // BLO loop
                0xEAFF_FFFE, // B .
            ],
            &[],
        );
        let mut core = GbaCore::new();
        core.load_rom(&rom).unwrap();
        core.memory.write_u8(TIMER0_ADDR + 2, 0x83); // enable, prescaler 1024

        let mut cycles = 0;
        while core.cpu.registers[1] < 2 || core.cpu.registers[15] != ROM_BASE + 0xD4 {
            cycles += core.cpu.step_with_cycles(&mut core.memory).unwrap();
            assert!(cycles < 4 * 1024, "skipped past the polled counter value");
        }
        assert!(cycles >= 2 * 1024);
    }

    #[test]
    fn halted_cpu_wakes_on_the_exact_vblank_request() {
        let mut rom = cartridge::synthetic_rom(*b"HALT", [0x2E, 0x00, 0x00, 0xEA]);
        rom.resize(0xC0, 0);
        rom.extend(0xEF02_0000u32.to_le_bytes()); // SWI Halt
        rom.extend(0xEAFF_FFFEu32.to_le_bytes()); // B .
        let mut core = GbaCore::new();
        core.load_rom(&rom).unwrap();
        core.memory.write_u16(DISPSTAT_ADDR, 1 << 3);
        core.memory.write_u16(IE_ADDR, 1);

        core.cpu.run_steps(&mut core.memory, 2).unwrap(); // B to entry; SWI Halt
        let mut halted_steps = 0;
        while core.memory.read_u16(IF_ADDR) == 0 {
            core.cpu.step(&mut core.memory).unwrap();
            halted_steps += 1;
        }

        assert_eq!(core.memory.read_u16(VCOUNT_ADDR), VISIBLE_SCANLINES as u16);
        assert!(
            halted_steps <= 2 * VISIBLE_SCANLINES,
            "halt skipped {halted_steps} times"
        );
        core.cpu.step(&mut core.memory).unwrap(); // resumes at the B . after the SWI
        assert_eq!(core.cpu.registers[15], ROM_BASE + 0xC4);
    }

    #[test]
    fn arm_runner_rejects_invalid_cartridge_header_before_execution() {
        let mut core = GbaCore::new();

        assert!(matches!(
            core.run_rom(&[0; 12], 2),
            Err(GbaError::Cartridge(CartridgeError::TruncatedHeader { .. }))
        ));
    }
}

#[wasm_bindgen(start)]
pub fn init() {
    console_error_panic_hook::set_once();
}

#[wasm_bindgen]
pub fn hello(name: &str) -> String {
    format!("Pecten ready: {}", name)
}

#[wasm_bindgen]
pub fn run_thumb_rom(rom: &[u8], steps: u32) -> Result<Vec<u8>, JsValue> {
    if steps > 1_000_000 {
        return Err(JsValue::from_str("step limit must be at most 1,000,000"));
    }

    let mut core = GbaCore::new();
    core.run_thumb_rom(rom, steps)
        .map_err(|error| JsValue::from_str(&error.to_string()))
}

#[wasm_bindgen]
pub fn run_rom(rom: &[u8], steps: u32) -> Result<Vec<u8>, JsValue> {
    if steps > 1_000_000 {
        return Err(JsValue::from_str("step limit must be at most 1,000,000"));
    }

    let mut core = GbaCore::new();
    core.run_rom(rom, steps)
        .map_err(|error| JsValue::from_str(&error.to_string()))
}

#[wasm_bindgen]
pub struct WasmEmulator {
    core: GbaCore,
}

#[wasm_bindgen]
impl WasmEmulator {
    /// With `boot_intro`, the first frames play the HLE BIOS boot animation.
    #[wasm_bindgen(constructor)]
    pub fn new(rom: &[u8], boot_intro: bool) -> Result<WasmEmulator, JsValue> {
        let mut core = GbaCore::new();
        core.load_rom(rom)
            .map_err(|error| JsValue::from_str(&error.to_string()))?;
        if boot_intro {
            core.start_boot_intro();
        }
        Ok(Self { core })
    }

    pub fn step_frame(&mut self) -> Result<Vec<u8>, JsValue> {
        self.core
            .step_frame()
            .map_err(|error| JsValue::from_str(&error.to_string()))
    }

    /// Detected backup type: `none`, `SRAM`, `FLASH512`, `FLASH1M`, or an unemulated type.
    pub fn backup_type(&self) -> String {
        self.core.memory.backup.kind().name().to_owned()
    }

    /// Current save data; empty when the cartridge has no emulated backup memory.
    pub fn backup_data(&self) -> Vec<u8> {
        self.core.memory.backup.data().to_vec()
    }

    /// Restores save data previously returned by `backup_data` for the same cartridge.
    pub fn load_backup(&mut self, data: &[u8]) -> Result<(), JsValue> {
        self.core
            .memory
            .backup
            .load(data)
            .map_err(|error| JsValue::from_str(&error.to_string()))
    }

    /// Snapshot of the machine for `load_state`; see `GbaCore::save_state` for what it covers.
    pub fn save_state(&self) -> Vec<u8> {
        self.core.save_state()
    }

    pub fn load_state(&mut self, data: &[u8]) -> Result<(), JsValue> {
        self.core
            .load_state(data)
            .map_err(|error| JsValue::from_str(&error.to_string()))
    }

    /// Palette RAM, VRAM, OAM and the display registers in one copy, for a debugger;
    /// see `GbaCore::read_video` for the layout.
    pub fn read_video(&self) -> Vec<u8> {
        self.core.read_video()
    }

    /// Turns the mGBA debug-log registers on, so a debugger can read what the game prints.
    pub fn set_debug_log_enabled(&mut self, enabled: bool) {
        self.core.set_debug_log_enabled(enabled);
    }

    /// Removes and returns the lines the ROM has printed since the last call, each as its
    /// mGBA level digit (0 fatal to 4 debug) followed by the text.
    pub fn take_debug_log(&mut self) -> Vec<String> {
        self.core
            .take_debug_log()
            .into_iter()
            .map(|line| format!("{}{}", line.level, line.text))
            .collect()
    }

    /// The most recently rendered frame (RGBA), for redrawing after `load_state`.
    pub fn frame(&self) -> Vec<u8> {
        self.core.gpu.framebuffer.clone()
    }

    /// Removes and returns the audio produced so far: interleaved left/right 16-bit samples
    /// at `audio_sample_rate()` Hz.
    pub fn take_audio_samples(&mut self) -> Vec<i16> {
        self.core.memory.apu.take_samples()
    }

    pub fn audio_sample_rate(&self) -> u32 {
        AUDIO_SAMPLE_RATE
    }

    /// True when save data changed since the last call.
    pub fn take_backup_dirty(&mut self) -> bool {
        self.core.memory.backup.take_dirty()
    }

    /// Sets the pressed buttons as a KEYINPUT bit mask (1 = pressed): A, B, Select, Start,
    /// Right, Left, Up, Down, R, L.
    pub fn set_pressed_keys(&mut self, pressed: u16) {
        self.core.set_pressed_keys(pressed);
    }

    /// Sets the time the cartridge clock shows, in whole seconds; see `GbaCore::set_local_time`.
    pub fn set_local_time(&mut self, seconds: f64) {
        self.core.set_local_time(seconds as i64);
    }

    /// Whole seconds from the local time to the time the cartridge clock shows; see
    /// `GbaCore::clock_offset`.
    pub fn clock_offset(&self) -> f64 {
        self.core.clock_offset() as f64
    }

    pub fn load_clock_offset(&mut self, seconds: f64) {
        self.core.load_clock_offset(seconds as i64);
    }

    pub fn take_clock_offset_dirty(&mut self) -> bool {
        self.core.take_clock_offset_dirty()
    }

    /// Reads `len` bytes of EWRAM or IWRAM at `addr`, for a debugger.
    pub fn read_ram(&self, addr: u32, len: u32) -> Result<Vec<u8>, JsValue> {
        self.core.read_ram(addr, len as usize).map_err(|error| JsValue::from_str(&error.to_string()))
    }

    /// Writes bytes to EWRAM or IWRAM at `addr`, for a debugger.
    pub fn write_ram(&mut self, addr: u32, data: &[u8]) -> Result<(), JsValue> {
        self.core.write_ram(addr, data).map_err(|error| JsValue::from_str(&error.to_string()))
    }

    /// Replaces bytes of the running cartridge at a ROM offset (0 is 0x08000000).
    pub fn patch_rom(&mut self, offset: u32, data: &[u8]) -> Result<(), JsValue> {
        self.core.patch_rom(offset as usize, data).map_err(|error| JsValue::from_str(&error.to_string()))
    }
}

#[wasm_bindgen]
pub fn inspect_rom(rom: &[u8]) -> Result<String, JsValue> {
    CartridgeHeader::parse(rom)
        .map(|header| header.summary())
        .map_err(|error| JsValue::from_str(&error.to_string()))
}
