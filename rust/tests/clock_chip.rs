//! The cartridge clock chip, driven only through cartridge memory and the core's public API.
//!
//! Expected values come from the Seiko S-3511A data sheet and GBATEK; see "Cartridge clock"
//! in `doc/rust-core/memory-map.md`.

use pecten::{DMA0_ADDR, GbaCore};

const DATA: u32 = 0x0800_00C4;
const DIRECTION: u32 = 0x0800_00C6;
const CONTROL: u32 = 0x0800_00C8;

/// What the ROM itself holds at the port addresses, to tell it apart from the registers.
const ROM_AT_PORT: [u8; 8] = [0xA1, 0xA2, 0xA3, 0xA4, 0xA5, 0xA6, 0xA7, 0xA8];

/// A valid header, `ROM_AT_PORT` at the port, an ARM program at 0xD0, and an SDK library string.
fn rom_running(program: &[u32], library: &[u8]) -> Vec<u8> {
    let mut rom = include_bytes!("fixtures/gba-tests/arm.gba")[..0xC0].to_vec();
    rom.extend_from_slice(&0xEA00_0002u32.to_le_bytes()); // B 0xD0
    rom.extend_from_slice(&ROM_AT_PORT);
    rom.resize(0xD0, 0);
    rom.extend(program.iter().flat_map(|opcode| opcode.to_le_bytes()));
    rom.extend_from_slice(library);
    rom.resize(0x200, 0);
    rom
}

fn rom(library: &[u8]) -> Vec<u8> {
    rom_running(&[0xEAFF_FFFE], library) // B .
}

fn core_with(rom: &[u8]) -> GbaCore {
    let mut core = GbaCore::new();
    core.load_rom(rom).unwrap();
    core
}

fn clock_core() -> GbaCore {
    core_with(&rom(b"SIIRTC_V001"))
}

/// Copies `units` halfwords or words with an immediate DMA3 transfer.
fn dma3(core: &mut GbaCore, source: u32, destination: u32, units: u16, words: bool) {
    let base = DMA0_ADDR + 3 * 12;
    core.memory.write_u32(base, source);
    core.memory.write_u32(base + 4, destination);
    core.memory.write_u16(base + 8, units);
    core.memory.write_u16(base + 10, (1 << 15) | u16::from(words) << 10);
    core.memory.run_pending_dma();
}

/// The eight bytes from 0x080000C4, read through every path a game can use.
fn port_bytes_by_every_path(core: &mut GbaCore, window: u32) -> [Vec<u8>; 5] {
    let base = window + 0xC4;
    let bytes = (0..8).map(|i| core.memory.read_u8(base + i)).collect();
    let halfwords = (0..4).flat_map(|i| core.memory.read_u16(base + i * 2).to_le_bytes()).collect();
    let words = (0..2).flat_map(|i| core.memory.read_u32(base + i * 4).to_le_bytes()).collect();
    dma3(core, base, 0x0200_0000, 4, false);
    let dma_halfwords = core.read_ram(0x0200_0000, 8).unwrap();
    dma3(core, base, 0x0200_0100, 2, true);
    let dma_words = core.read_ram(0x0200_0100, 8).unwrap();
    [bytes, halfwords, words, dma_halfwords, dma_words]
}

#[test]
fn port_reads_return_rom_until_read_enable_is_set() {
    let mut core = clock_core();
    core.memory.write_u16(DIRECTION, 0xFFF7);
    core.memory.write_u16(DATA, 0xFFF1);
    for window in [0x0800_0000, 0x0A00_0000, 0x0C00_0000] {
        for bytes in port_bytes_by_every_path(&mut core, window) {
            assert_eq!(bytes, ROM_AT_PORT);
        }
    }

    core.memory.write_u16(CONTROL, 0xFFFF);
    for window in [0x0800_0000, 0x0A00_0000, 0x0C00_0000] {
        for bytes in port_bytes_by_every_path(&mut core, window) {
            // Four data lines, four direction bits, read-enable, and then ROM again.
            assert_eq!(bytes, [0x01, 0, 0x07, 0, 0x01, 0, 0xA7, 0xA8]);
        }
    }

    core.memory.write_u16(CONTROL, 0);
    for bytes in port_bytes_by_every_path(&mut core, 0x0800_0000) {
        assert_eq!(bytes, ROM_AT_PORT);
    }
}

#[test]
fn port_is_written_by_halfword_word_and_dma_but_not_by_byte_stores() {
    let registers = |core: &GbaCore| {
        [DATA, DIRECTION, CONTROL].map(|address| core.memory.read_u16(address))
    };

    let mut core = clock_core();
    core.memory.write_u32(CONTROL, 1);
    core.memory.write_u32(DATA, 0x0007_0005);
    assert_eq!(registers(&core), [5, 7, 1], "word stores");

    for (index, value) in [4u16, 7, 1].into_iter().enumerate() {
        core.memory.write_u16(0x0200_0000 + index as u32 * 2, value);
    }
    dma3(&mut core, 0x0200_0000, DATA, 3, false);
    assert_eq!(registers(&core), [4, 7, 1], "halfword DMA");

    core.memory.write_u32(0x0200_0000, 0x0007_0001);
    dma3(&mut core, 0x0200_0000, DATA, 1, true);
    assert_eq!(registers(&core), [1, 7, 1], "word DMA");

    for address in DATA..=CONTROL + 1 {
        core.memory.write_u8(address, 0);
    }
    assert_eq!(registers(&core), [1, 7, 1], "byte stores do not reach the cartridge port");
}

#[test]
fn cartridges_without_the_clock_library_have_no_port() {
    let image = rom(b"SIIRTC_");
    let mut core = core_with(&image);
    core.memory.write_u16(CONTROL, 1);
    core.memory.write_u16(DIRECTION, 7);
    core.memory.write_u32(DATA, 0x0007_0007);
    for bytes in port_bytes_by_every_path(&mut core, 0x0800_0000) {
        assert_eq!(bytes, ROM_AT_PORT);
    }
    assert_eq!(core.memory.cartridge, image);
}

// Lines of the data register.
const SCK: u16 = 1;
const SIO: u16 = 2;
const CS: u16 = 4;

// Command bytes as the data sheet writes them, most significant bit first: 0110, three
// command bits, and 1 to read.
const RESET: u8 = 0x60;
const WRITE_STATUS: u8 = 0x62;
const READ_STATUS: u8 = 0x63;
const WRITE_DATE_TIME: u8 = 0x64;
const READ_DATE_TIME: u8 = 0x65;
const WRITE_TIME: u8 = 0x66;
const READ_TIME: u8 = 0x67;

const STATUS_24_HOUR: u8 = 0x40;

/// Selects the chip and sends a command, most significant bit first.
fn begin(core: &mut GbaCore, command: u8) {
    core.memory.write_u16(CONTROL, 1);
    core.memory.write_u16(DATA, SCK);
    core.memory.write_u16(DIRECTION, SCK | SIO | CS);
    core.memory.write_u16(DATA, SCK | CS);
    for bit in (0..8).rev() {
        send_bit(core, command >> bit & 1);
    }
}

fn send_bit(core: &mut GbaCore, bit: u8) {
    let sio = u16::from(bit) * SIO;
    core.memory.write_u16(DATA, CS | sio);
    core.memory.write_u16(DATA, CS | sio | SCK);
}

/// Parameter bytes travel least significant bit first.
fn send_byte(core: &mut GbaCore, byte: u8) {
    for bit in 0..8 {
        send_bit(core, byte >> bit & 1);
    }
}

fn receive_byte(core: &mut GbaCore) -> u8 {
    core.memory.write_u16(DIRECTION, SCK | CS);
    (0..8).fold(0, |byte, bit| {
        core.memory.write_u16(DATA, CS);
        core.memory.write_u16(DATA, CS | SCK);
        byte | u8::from(core.memory.read_u16(DATA) & SIO != 0) << bit
    })
}

fn end(core: &mut GbaCore) {
    core.memory.write_u16(DATA, SCK);
}

fn read_chip(core: &mut GbaCore, command: u8, bytes: usize) -> Vec<u8> {
    begin(core, command);
    let data = (0..bytes).map(|_| receive_byte(core)).collect();
    end(core);
    data
}

fn write_chip(core: &mut GbaCore, command: u8, data: &[u8]) {
    begin(core, command);
    for &byte in data {
        send_byte(core, byte);
    }
    end(core);
}

/// 2024-07-09 (a Tuesday) at 15:04:59; `date -u -d '2024-07-09 15:04:59' +%s`.
const JULY_9_2024: i64 = 1_720_537_499;

#[test]
fn date_and_time_are_read_as_bcd() {
    let mut core = clock_core();
    core.set_local_time(JULY_9_2024);

    // Hour bit 7 is the PM flag, which reads 1 from 12 o'clock in 24-hour mode too.
    let date_time = [0x24, 0x07, 0x09, 2, 0x95, 0x04, 0x59];
    assert_eq!(read_chip(&mut core, READ_DATE_TIME, 7), date_time);
    assert_eq!(read_chip(&mut core, READ_TIME, 3), [0x95, 0x04, 0x59]);

    core.set_local_time(JULY_9_2024 + 1);
    assert_eq!(read_chip(&mut core, READ_TIME, 3), [0x95, 0x05, 0x00]);
}

#[test]
fn a_clock_without_a_host_time_shows_a_fixed_date() {
    let mut core = clock_core();
    let expected = [0x00, 0x01, 0x01, 6, 0x00, 0x00, 0x00]; // Saturday, 2000-01-01
    assert_eq!(read_chip(&mut core, READ_DATE_TIME, 7), expected);
    core.step_frame().unwrap();
    assert_eq!(read_chip(&mut core, READ_DATE_TIME, 7), expected);
}

#[test]
fn the_host_time_survives_loading_a_cartridge() {
    let mut core = GbaCore::new();
    core.set_local_time(JULY_9_2024);
    core.load_rom(&rom(b"SIIRTC_V001")).unwrap();
    assert_eq!(read_chip(&mut core, READ_TIME, 3), [0x95, 0x04, 0x59]);
}

#[test]
fn status_register_reports_no_dead_battery_and_keeps_only_its_documented_bits() {
    let mut core = clock_core();
    assert_eq!(read_chip(&mut core, READ_STATUS, 1), [STATUS_24_HOUR]);

    write_chip(&mut core, WRITE_STATUS, &[0xFF]);
    // Bit 7 (power) is read-only; bits 4, 2, and 0 always read 0.
    assert_eq!(read_chip(&mut core, READ_STATUS, 1), [0x6A]);
    write_chip(&mut core, WRITE_STATUS, &[0x00]);
    assert_eq!(read_chip(&mut core, READ_STATUS, 1), [0x00]);
}

#[test]
fn reset_clears_the_status_register_whatever_its_read_write_bit() {
    for command in [RESET, RESET | 1] {
        let mut core = clock_core();
        write_chip(&mut core, WRITE_STATUS, &[0x6A]);
        write_chip(&mut core, command, &[]);
        assert_eq!(read_chip(&mut core, READ_STATUS, 1), [0x00]);
    }
}

#[test]
fn twelve_hour_mode_counts_0_to_11_with_a_pm_flag() {
    const MIDNIGHT: i64 = 1_720_483_200; // 2024-07-09 00:00:00
    // Hour of the day, register in 24-hour mode, register in 12-hour mode.
    let hours = [
        (0, 0x00, 0x00),
        (9, 0x09, 0x09),
        (11, 0x11, 0x11),
        (12, 0x92, 0x80),
        (13, 0x93, 0x81),
        (22, 0xA2, 0x90),
        (23, 0xA3, 0x91),
    ];
    for (hour, in_24_hour_mode, in_12_hour_mode) in hours {
        let mut core = clock_core();
        core.set_local_time(MIDNIGHT + hour * 3600);
        assert_eq!(read_chip(&mut core, READ_TIME, 1), [in_24_hour_mode], "{hour}:00");
        write_chip(&mut core, WRITE_STATUS, &[0x00]);
        assert_eq!(read_chip(&mut core, READ_TIME, 1), [in_12_hour_mode], "{hour}:00");
        assert_eq!(read_chip(&mut core, READ_DATE_TIME, 7)[4], in_12_hour_mode, "{hour}:00");
    }
}

#[test]
fn dates_roll_over_at_month_ends_leap_days_and_midnight() {
    // The last second of a day from `date -u +%s`, then the registers one second later.
    let cases: [(&str, i64, [u8; 4], [u8; 4]); 8] = [
        ("common-year February", 1_677_628_799, [0x23, 0x02, 0x28, 2], [0x23, 0x03, 0x01, 3]),
        ("day before a leap day", 1_709_164_799, [0x24, 0x02, 0x28, 3], [0x24, 0x02, 0x29, 4]),
        ("leap day", 1_709_251_199, [0x24, 0x02, 0x29, 4], [0x24, 0x03, 0x01, 5]),
        ("leap day in 2000", 951_868_799, [0x00, 0x02, 0x29, 2], [0x00, 0x03, 0x01, 3]),
        ("30-day month", 1_714_521_599, [0x24, 0x04, 0x30, 2], [0x24, 0x05, 0x01, 3]),
        ("31-day month", 1_722_470_399, [0x24, 0x07, 0x31, 3], [0x24, 0x08, 0x01, 4]),
        ("ordinary midnight", 1_720_569_599, [0x24, 0x07, 0x09, 2], [0x24, 0x07, 0x10, 3]),
        ("new year", 1_735_689_599, [0x24, 0x12, 0x31, 2], [0x25, 0x01, 0x01, 3]),
    ];
    let mut core = clock_core();
    for (name, last_second, before, after) in cases {
        core.set_local_time(last_second);
        let expected = [&before[..], &[0xA3, 0x59, 0x59]].concat();
        assert_eq!(read_chip(&mut core, READ_DATE_TIME, 7), expected, "{name}");
        core.set_local_time(last_second + 1);
        let expected = [&after[..], &[0x00, 0x00, 0x00]].concat();
        assert_eq!(read_chip(&mut core, READ_DATE_TIME, 7), expected, "{name}, next day");
    }
}

#[test]
fn a_host_time_outside_the_chips_calendar_wraps_into_it() {
    let mut core = clock_core();
    core.set_local_time(4_102_444_799); // 2099-12-31 23:59:59
    assert_eq!(read_chip(&mut core, READ_DATE_TIME, 3), [0x99, 0x12, 0x31]);
    core.set_local_time(4_102_444_800);
    assert_eq!(read_chip(&mut core, READ_DATE_TIME, 3), [0x00, 0x01, 0x01]);
    for seconds in [i64::MIN, -1, 0, i64::MAX] {
        core.set_local_time(seconds);
        for digits in read_chip(&mut core, READ_DATE_TIME, 4) {
            assert!(digits & 0xF < 10 && digits >> 4 < 10, "{seconds}: {digits:#04X}");
        }
    }
}

#[test]
fn a_written_date_and_time_continue_with_the_host_time() {
    let mut core = clock_core();
    core.set_local_time(JULY_9_2024);
    let written = [0x05, 0x12, 0x31, 6, 0xA3, 0x59, 0x58]; // Saturday, 2005-12-31
    write_chip(&mut core, WRITE_DATE_TIME, &written);
    assert_eq!(read_chip(&mut core, READ_DATE_TIME, 7), written);

    core.set_local_time(JULY_9_2024 + 2);
    assert_eq!(read_chip(&mut core, READ_DATE_TIME, 7), [0x06, 0x01, 0x01, 0, 0x00, 0x00, 0x00]);
}

#[test]
fn a_written_time_keeps_the_date() {
    let mut core = clock_core();
    core.set_local_time(JULY_9_2024);
    write_chip(&mut core, WRITE_TIME, &[0x00, 0x01, 0x02]);
    let july_9 = [0x24, 0x07, 0x09, 2];
    assert_eq!(read_chip(&mut core, READ_DATE_TIME, 7), [&july_9[..], &[0x00, 0x01, 0x02]].concat());
    write_chip(&mut core, WRITE_TIME, &[0xA3, 0x59, 0x59]);
    assert_eq!(read_chip(&mut core, READ_DATE_TIME, 7), [&july_9[..], &[0xA3, 0x59, 0x59]].concat());
    core.set_local_time(JULY_9_2024 + 1);
    assert_eq!(read_chip(&mut core, READ_DATE_TIME, 7), [0x24, 0x07, 0x10, 3, 0x00, 0x00, 0x00]);
}

#[test]
fn a_written_day_of_the_week_is_kept_whatever_the_date() {
    for weekday in 0..7 {
        let mut core = clock_core();
        core.set_local_time(JULY_9_2024);
        let written = [0x24, 0x02, 0x28, weekday, 0xA3, 0x59, 0x59];
        write_chip(&mut core, WRITE_DATE_TIME, &written);
        assert_eq!(read_chip(&mut core, READ_DATE_TIME, 7), written);
        write_chip(&mut core, WRITE_TIME, &[0xA3, 0x59, 0x58]);
        core.set_local_time(JULY_9_2024 + 2);
        let next_day = [0x24, 0x02, 0x29, (weekday + 1) % 7, 0x00, 0x00, 0x00];
        assert_eq!(read_chip(&mut core, READ_DATE_TIME, 7), next_day);
    }
}

#[test]
fn a_time_written_in_12_hour_mode_takes_the_pm_flag() {
    // Hour written in 12-hour mode, then the hour register in 24-hour mode.
    for (written, shown) in [(0x00, 0x00), (0x11, 0x11), (0x80, 0x92), (0x91, 0xA3)] {
        let mut core = clock_core();
        write_chip(&mut core, WRITE_STATUS, &[0x00]);
        write_chip(&mut core, WRITE_TIME, &[written, 0x30, 0x00]);
        assert_eq!(read_chip(&mut core, READ_TIME, 1), [written]);
        write_chip(&mut core, WRITE_STATUS, &[STATUS_24_HOUR]);
        assert_eq!(read_chip(&mut core, READ_TIME, 1), [shown]);
    }
}

/// The data sheet's "None-existent data processing" table and its end-of-month correction.
#[test]
fn written_data_that_does_not_exist_is_corrected() {
    let valid = [0x24, 0x07, 0x09, 2, 0x10, 0x20, 0x30];
    // Register, the values written to it, and what it then reads.
    let cases: [(usize, &[u8], u8); 6] = [
        (0, &[0x0A, 0x9F, 0xA0, 0xFF], 0x00),
        (1, &[0x00, 0x13, 0x19, 0x0A, 0x1F], 0x01),
        (2, &[0x00, 0x32, 0x39, 0x0A, 0x2F], 0x01),
        (3, &[7], 0),
        (4, &[0x24, 0x29, 0x30, 0x3F, 0x0A, 0x1F], 0x00),
        (5, &[0x60, 0x79, 0x0A, 0x5F], 0x00),
    ];
    for (register, values, corrected) in cases {
        for &value in values {
            let (mut written, mut expected) = (valid, valid);
            written[register] = value;
            expected[register] = corrected;
            let mut core = clock_core();
            write_chip(&mut core, WRITE_DATE_TIME, &written);
            let shown = read_chip(&mut core, READ_DATE_TIME, 7);
            assert_eq!(shown, expected, "register {register}: {value:#04X}");
        }
    }
    for value in [0x12, 0x19, 0x0A, 0x1F] {
        let mut core = clock_core();
        write_chip(&mut core, WRITE_STATUS, &[0x00]);
        write_chip(&mut core, WRITE_TIME, &[value, 0x20, 0x30]);
        assert_eq!(read_chip(&mut core, READ_TIME, 3), [0x00, 0x20, 0x30], "{value:#04X}");
    }
}

#[test]
fn written_seconds_that_do_not_exist_carry_into_the_minute_a_second_later() {
    for second in [0x60, 0x79, 0x0A, 0x5F] {
        let mut core = clock_core();
        core.set_local_time(JULY_9_2024);
        write_chip(&mut core, WRITE_TIME, &[0x10, 0x20, second]);
        core.set_local_time(JULY_9_2024 + 1);
        assert_eq!(read_chip(&mut core, READ_TIME, 3), [0x10, 0x21, 0x00], "{second:#04X}");
    }
}

#[test]
fn a_written_day_past_the_end_of_its_month_becomes_the_first_of_the_next() {
    let cases = [
        ([0x23, 0x02, 0x29], [0x23, 0x03, 0x01]),
        ([0x24, 0x02, 0x30], [0x24, 0x03, 0x01]),
        ([0x24, 0x02, 0x31], [0x24, 0x03, 0x01]),
        ([0x24, 0x04, 0x31], [0x24, 0x05, 0x01]),
        ([0x24, 0x02, 0x29], [0x24, 0x02, 0x29]),
        ([0x99, 0x12, 0x31], [0x99, 0x12, 0x31]),
    ];
    for (written, shown) in cases {
        let mut core = clock_core();
        write_chip(&mut core, WRITE_DATE_TIME, &[&written[..], &[0, 0, 0, 0]].concat());
        assert_eq!(read_chip(&mut core, READ_DATE_TIME, 3), shown);
    }
}

#[test]
fn reset_sets_the_clock_to_the_start_of_its_calendar() {
    for command in [RESET, RESET | 1] {
        let mut core = clock_core();
        core.set_local_time(JULY_9_2024);
        write_chip(&mut core, command, &[]);
        assert_eq!(read_chip(&mut core, READ_DATE_TIME, 7), [0x00, 0x01, 0x01, 0, 0, 0, 0]);
        core.set_local_time(JULY_9_2024 + 61);
        assert_eq!(read_chip(&mut core, READ_DATE_TIME, 7), [0x00, 0x01, 0x01, 0, 0, 1, 1]);
    }
}

#[test]
fn deselecting_the_chip_abandons_the_transfer() {
    let mut core = clock_core();
    // A command and a status byte, each cut short after seven bits.
    begin(&mut core, READ_STATUS);
    end(&mut core);
    core.memory.write_u16(DATA, SCK | CS);
    for bit in (1..8).rev() {
        send_bit(&mut core, WRITE_STATUS >> bit & 1);
    }
    end(&mut core);
    begin(&mut core, WRITE_STATUS);
    for _ in 0..7 {
        send_bit(&mut core, 0);
    }
    end(&mut core);
    assert_eq!(read_chip(&mut core, READ_STATUS, 1), [STATUS_24_HOUR]);
}

#[test]
fn unknown_commands_and_surplus_clocks_are_ignored() {
    let mut core = clock_core();
    core.set_local_time(JULY_9_2024);
    // A wrong fixed code, the alarm registers, and the test commands, written then read.
    for command in [0x00, 0x92, 0xF2, 0x68, 0x6A, 0x6C, 0x6E] {
        write_chip(&mut core, command, &[0x00; 4]);
        assert_eq!(read_chip(&mut core, command | 1, 2), [0xFF, 0xFF], "{command:#04X}");
    }
    // Only the first parameter byte of a status write counts.
    write_chip(&mut core, WRITE_STATUS, &[STATUS_24_HOUR, 0x00, 0x00]);
    assert_eq!(read_chip(&mut core, READ_STATUS, 3), [STATUS_24_HOUR, 0xFF, 0xFF]);
    let long_read = read_chip(&mut core, READ_DATE_TIME, 40);
    assert_eq!(long_read[..7], [0x24, 0x07, 0x09, 2, 0x95, 0x04, 0x59]);
    assert_eq!(long_read[7..], [0xFF; 33]);
}

#[test]
fn a_transfer_shows_one_moment_even_when_the_host_time_changes() {
    let mut core = clock_core();
    core.set_local_time(1_735_689_599); // 2024-12-31 23:59:59
    begin(&mut core, READ_DATE_TIME);
    let mut date_time = vec![receive_byte(&mut core)];
    core.set_local_time(1_735_689_600);
    date_time.extend((0..6).map(|_| receive_byte(&mut core)));
    end(&mut core);
    assert_eq!(date_time, [0x24, 0x12, 0x31, 2, 0xA3, 0x59, 0x59]);
}

/// Reads the time over and over, keeps its hour, minute, and second in r7, and shows the
/// minute and second as the backdrop color.
const SHOW_TIME: [u32; 39] = [
    0xE3A0_0302, // MOV r0, #0x08000000
    0xE280_00C4, // ADD r0, r0, #0xC4            (the port)
    0xE3A0_5405, // MOV r5, #0x05000000          (the backdrop color)
    0xE3A0_1001, // MOV r1, #1
    0xE1C0_10B4, // STRH r1, [r0, #4]            (read enable)
    0xE3A0_1001, // again: MOV r1, #1
    0xE1C0_10B0, // STRH r1, [r0]                (SCK high, CS low)
    0xE3A0_1007, // MOV r1, #7
    0xE1C0_10B2, // STRH r1, [r0, #2]            (drive all lines)
    0xE3A0_1005, // MOV r1, #5
    0xE1C0_10B0, // STRH r1, [r0]                (SCK high, CS high)
    0xE3A0_20E6, // MOV r2, #0xE6                (read the time, first bit in bit 0)
    0xE3A0_3008, // MOV r3, #8
    0xE202_1001, // send: AND r1, r2, #1
    0xE1A0_1081, // MOV r1, r1, LSL #1
    0xE381_1004, // ORR r1, r1, #4
    0xE1C0_10B0, // STRH r1, [r0]                (SCK low)
    0xE381_1001, // ORR r1, r1, #1
    0xE1C0_10B0, // STRH r1, [r0]                (SCK high)
    0xE1A0_20A2, // MOV r2, r2, LSR #1
    0xE253_3001, // SUBS r3, r3, #1
    0x1AFF_FFF6, // BNE send
    0xE3A0_1005, // MOV r1, #5
    0xE1C0_10B2, // STRH r1, [r0, #2]            (release SIO)
    0xE3A0_3018, // MOV r3, #24
    0xE3A0_1004, // receive: MOV r1, #4
    0xE1C0_10B0, // STRH r1, [r0]                (SCK low)
    0xE3A0_1005, // MOV r1, #5
    0xE1C0_10B0, // STRH r1, [r0]                (SCK high)
    0xE1D0_10B0, // LDRH r1, [r0]
    0xE201_1002, // AND r1, r1, #2
    0xE1A0_40A4, // MOV r4, r4, LSR #1
    0xE184_4B01, // ORR r4, r4, r1, LSL #22      (SIO into bit 23)
    0xE253_3001, // SUBS r3, r3, #1
    0x1AFF_FFF5, // BNE receive
    0xE3C4_74FF, // BIC r7, r4, #0xFF000000
    0xE1A0_1427, // MOV r1, r7, LSR #8
    0xE1C5_10B0, // STRH r1, [r5]                (show the minute and second)
    0xEAFF_FFDD, // B again
];

fn show_time_core() -> GbaCore {
    core_with(&rom_running(&SHOW_TIME, b"SIIRTC_V001"))
}

/// Runs `frames` frames and returns each frame with the registers after it.
fn record(core: &mut GbaCore, frames: usize) -> Vec<(Vec<u8>, [u32; 16])> {
    (0..frames).map(|_| (core.step_frame().unwrap(), core.cpu.registers)).collect()
}

#[test]
fn a_running_game_follows_the_host_time() {
    let mut core = show_time_core();
    for (seconds, shown) in [(0, 0x59_04_95), (1, 0x00_05_95), (3600, 0x59_04_96)] {
        core.set_local_time(JULY_9_2024 + seconds);
        core.step_frame().unwrap();
        assert_eq!(core.cpu.registers[7], shown, "{seconds} s later");
    }
}

#[test]
fn runs_without_a_host_time_are_identical() {
    assert!(record(&mut show_time_core(), 4) == record(&mut show_time_core(), 4));
}

/// Longest step of a loop that does nothing but read the data register.
fn longest_polling_step(library: &[u8]) -> u32 {
    let program = [
        0xE3A0_0302, // MOV r0, #0x08000000
        0xE280_00C4, // ADD r0, r0, #0xC4            (the port)
        0xE1D0_10B0, // poll: LDRH r1, [r0]
        0xE311_0002, // TST r1, #2
        0xEAFF_FFFC, // B poll
    ];
    let mut core = core_with(&rom_running(&program, library));
    core.memory.write_u16(CONTROL, 1);
    (0..100).map(|_| core.cpu.step_with_cycles(&mut core.memory).unwrap()).max().unwrap()
}

#[test]
fn a_loop_polling_the_clock_port_is_not_skipped() {
    assert!(longest_polling_step(b"") > 500, "a loop polling ROM is skipped");
    assert!(longest_polling_step(b"SIIRTC_V001") < 50, "skipped a loop polling the port");
}

/// States are taken all the way through a transfer. In each case the restored core has
/// another host time and chip state before the load.
#[test]
fn a_state_taken_during_a_transfer_replays_identically() {
    const STEPS_PER_READ: usize = 8 * 9 + 24 * 10 + 20;
    for steps in (0..STEPS_PER_READ).step_by(5) {
        let mut original = show_time_core();
        write_chip(&mut original, WRITE_STATUS, &[0x00]); // 12-hour mode
        original.set_local_time(JULY_9_2024);
        original.step_frame().unwrap();
        for _ in 0..steps {
            original.cpu.step(&mut original.memory).unwrap();
        }
        let state = original.save_state();
        let mut restored = show_time_core();
        restored.set_local_time(0);
        restored.load_state(&state).unwrap();

        // The transfer in progress finishes with the time it started with.
        for core in [&mut original, &mut restored] {
            core.set_local_time(JULY_9_2024 + 7 * 3600 + 61);
        }
        for step in 0..STEPS_PER_READ {
            original.cpu.step(&mut original.memory).unwrap();
            restored.cpu.step(&mut restored.memory).unwrap();
            assert_eq!(
                restored.cpu.registers, original.cpu.registers,
                "saved after {steps} steps, {step} steps later"
            );
        }
        assert!(
            record(&mut restored, 2) == record(&mut original, 2),
            "saved after {steps} steps"
        );
    }
}

#[test]
fn loading_a_state_leaves_the_clock_at_the_host_time() {
    let mut core = show_time_core();
    core.set_local_time(JULY_9_2024);
    core.step_frame().unwrap();
    let state = core.save_state();
    core.set_local_time(JULY_9_2024 + 3600);
    core.load_state(&state).unwrap();
    assert_eq!(read_chip(&mut core, READ_TIME, 3), [0x96, 0x04, 0x59]);
}

#[test]
fn the_host_learns_of_a_changed_offset_and_restores_it() {
    let mut core = clock_core();
    core.set_local_time(JULY_9_2024);
    assert_eq!(core.clock_offset(), 0);
    read_chip(&mut core, READ_DATE_TIME, 7);
    // Writing the time the clock already shows changes nothing.
    write_chip(&mut core, WRITE_TIME, &[0x95, 0x04, 0x59]);
    assert!(!core.take_clock_offset_dirty());

    write_chip(&mut core, WRITE_TIME, &[0x94, 0x04, 0x58]);
    assert_eq!(core.clock_offset(), -3601);
    assert!(core.take_clock_offset_dirty());
    assert!(!core.take_clock_offset_dirty(), "reported once");

    // The next session, ten seconds later.
    let mut core = clock_core();
    core.load_clock_offset(-3601);
    core.set_local_time(JULY_9_2024 + 10);
    assert_eq!(read_chip(&mut core, READ_TIME, 3), [0x94, 0x05, 0x08]);
    assert!(!core.take_clock_offset_dirty(), "restoring is not a change by the game");
}

#[test]
fn each_cartridge_starts_without_an_offset() {
    let mut core = clock_core();
    write_chip(&mut core, WRITE_TIME, &[0x12, 0x00, 0x00]);
    core.load_rom(&rom(b"SIIRTC_V001")).unwrap();
    assert_eq!(core.clock_offset(), 0);
    assert!(!core.take_clock_offset_dirty());
}

#[test]
fn loading_a_state_leaves_a_clock_set_afterwards_alone() {
    let mut core = clock_core();
    core.set_local_time(JULY_9_2024);
    write_chip(&mut core, WRITE_TIME, &[0x08, 0x00, 0x00]);
    core.take_clock_offset_dirty();
    let state = core.save_state();

    let written = [0x30, 0x01, 0x02, 4, 0x09, 0x10, 0x11];
    write_chip(&mut core, WRITE_DATE_TIME, &written);
    let offset = core.clock_offset();
    core.load_state(&state).unwrap();
    assert_eq!(core.clock_offset(), offset);
    assert!(core.take_clock_offset_dirty(), "the change is still reported");
    assert_eq!(read_chip(&mut core, READ_DATE_TIME, 7), written);
}

#[test]
fn extreme_offsets_and_host_times_do_not_panic() {
    for offset in [i64::MIN, -1, i64::MAX] {
        for seconds in [i64::MIN, 0, i64::MAX] {
            let mut core = clock_core();
            core.set_local_time(seconds);
            core.load_clock_offset(offset);
            read_chip(&mut core, READ_DATE_TIME, 7);
            write_chip(&mut core, WRITE_TIME, &[0xA3, 0x59, 0x59]);
            write_chip(&mut core, WRITE_DATE_TIME, &[0xFF; 7]);
            read_chip(&mut core, READ_DATE_TIME, 7);
        }
    }
}
