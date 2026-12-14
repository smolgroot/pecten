//! The cartridge clock: a Seiko S-3511A real-time clock behind the four-line cartridge port.
//!
//! The port takes the place of six ROM bytes, and games bit-bang the chip's serial protocol
//! through it. The chip is present when the ROM contains the SDK's clock library string.

use crate::state::impl_state;
use std::ops::RangeInclusive;

/// ROM offsets of the port: the data, direction, and control halfwords.
const PORT_DATA: usize = 0xC4;
const PORT_DIRECTION: usize = 0xC6;
const PORT_CONTROL: usize = 0xC8;
const PORT_LINES: u8 = 0x0F;

/// Port lines wired to the chip: serial clock, serial data, and chip select.
const SCK: u8 = 1 << 0;
const SIO: u8 = 1 << 1;
const CS: u8 = 1 << 2;

/// Commands as received, first bit in bit 0: the fixed code 0110, the command, and `READ`.
const READ: u8 = 1 << 7;
const COMMAND_RESET: u8 = 0b000_0110;
const COMMAND_STATUS: u8 = 0b100_0110;
const COMMAND_DATE_TIME: u8 = 0b010_0110;
const COMMAND_TIME: u8 = 0b110_0110;
const COMMAND_BITS: u8 = 8;

/// Status bits that keep what is written: 12/24-hour mode and the interrupt enables. Bit 7,
/// power failure, is read-only and stays 0 because the battery never runs out.
const STATUS_WRITABLE: u8 = 0x6A;
const STATUS_24_HOUR: u8 = 1 << 6;
const HOUR_PM: u8 = 1 << 7;

const SECONDS_PER_DAY: i64 = 24 * 60 * 60;
/// 2000-01-01 00:00:00, the start of the chip's calendar, in seconds since 1970.
const CALENDAR_START: i64 = 946_684_800;
/// The chip counts the years 00 to 99, and every fourth one is a leap year.
const CALENDAR_DAYS: i64 = 100 * 365 + 25;
/// 2000-01-01 was a Saturday. The week starts with Sunday as day 0.
const CALENDAR_START_WEEKDAY: i64 = 6;

#[derive(Debug, Clone)]
pub struct ClockChip {
    present: bool,
    /// Local date and time from the host, in seconds since 1970.
    local_time: i64,
    /// Seconds from the host's time to the time the chip shows: what a game changes by setting
    /// the clock.
    offset: i64,
    offset_dirty: bool,
    /// Levels the game puts on the lines it drives.
    data: u8,
    /// Lines driven by the game (1) or left to the chip (0).
    direction: u8,
    read_enabled: bool,
    /// Level the chip puts on the serial data line.
    sio_output: bool,
    /// Bits transferred since the chip was selected: the command, then its parameters.
    bits: u8,
    command: u8,
    /// Parameter bytes of the transfer: latched when a read begins, or received so far.
    parameters: [u8; 7],
    /// Status register, which GBATEK calls the control register.
    status: u8,
}

// The ROM decides whether the chip is there, and the host owns the time. The offset belongs to
// the game's save, so loading a state never moves the clock back.
impl_state!(ClockChip {
    data, direction, read_enabled, sio_output, bits, command, parameters, status,
} skip { present, local_time, offset, offset_dirty });

impl Default for ClockChip {
    fn default() -> Self {
        Self {
            present: false,
            local_time: CALENDAR_START,
            offset: 0,
            offset_dirty: false,
            data: 0,
            direction: 0,
            read_enabled: false,
            sio_output: true,
            bits: 0,
            command: 0,
            parameters: [0; 7],
            // As a game leaves a working clock.
            status: STATUS_24_HOUR,
        }
    }
}

impl ClockChip {
    pub fn set_local_time(&mut self, seconds: i64) {
        self.local_time = seconds;
    }

    pub fn offset(&self) -> i64 {
        self.offset
    }

    /// Restores an offset that the host stored.
    pub fn load_offset(&mut self, seconds: i64) {
        self.offset = seconds;
        self.offset_dirty = false;
    }

    /// Reports whether the game changed the offset since the last call.
    pub fn take_offset_dirty(&mut self) -> bool {
        std::mem::take(&mut self.offset_dirty)
    }

    /// The clock of a newly inserted cartridge, if it has one.
    pub fn insert(&mut self, rom: &[u8]) {
        let library = b"SIIRTC_V";
        *self = Self {
            present: rom.windows(library.len()).any(|window| window == library),
            local_time: self.local_time,
            ..Self::default()
        };
    }

    /// True when the port, not the ROM, answers a read at this ROM offset.
    #[inline(always)]
    pub fn answers_read(&self, offset: usize) -> bool {
        (PORT_DATA..PORT_CONTROL + 2).contains(&offset) && self.read_enabled
    }

    pub fn read(&self, offset: usize) -> u8 {
        match offset {
            PORT_DATA => self.lines(),
            PORT_DIRECTION => self.direction,
            PORT_CONTROL => u8::from(self.read_enabled),
            _ => 0,
        }
    }

    pub fn write(&mut self, offset: usize, value: u16) {
        if !self.present {
            return;
        }
        let before = self.lines();
        match offset {
            PORT_DATA => self.data = value as u8 & PORT_LINES,
            PORT_DIRECTION => self.direction = value as u8 & PORT_LINES,
            PORT_CONTROL => self.read_enabled = value & 1 != 0,
            _ => {}
        }
        self.lines_changed(before, self.lines());
    }

    /// Levels on the port. The chip only drives serial data; other undriven lines are low.
    fn lines(&self) -> u8 {
        let chip = if self.sio_output { SIO } else { 0 };
        (self.data & self.direction) | (chip & !self.direction)
    }

    fn lines_changed(&mut self, before: u8, after: u8) {
        if after & CS == 0 {
            self.bits = 0;
            self.sio_output = true;
            return;
        }
        // The chip sees a high clock while it is not selected.
        let clock_was_high = before & CS == 0 || before & SCK != 0;
        match (clock_was_high, after & SCK != 0) {
            // Data must be stable before the rising edge, so the level from before it counts.
            (false, true) => self.clock_rose(before & SIO != 0),
            (true, false) => self.clock_fell(),
            _ => {}
        }
    }

    /// The chip takes a bit of the command, or of the data written to it.
    fn clock_rose(&mut self, sio: bool) {
        if self.bits < COMMAND_BITS {
            set_bit(&mut self.command, self.bits, sio);
            self.bits += 1;
            if self.bits == COMMAND_BITS {
                self.begin_command();
            }
        } else if self.command & READ == 0 {
            let position = self.bits - COMMAND_BITS;
            let Some(byte) = self.parameters.get_mut(usize::from(position / 8)) else {
                return;
            };
            set_bit(byte, position % 8, sio);
            self.bits += 1;
            // A register takes its new value with the last bit of it.
            match (self.command, position) {
                (COMMAND_STATUS, 7) => self.status = self.parameters[0] & STATUS_WRITABLE,
                (COMMAND_DATE_TIME, 55) => self.set_date_time(self.parameters),
                (COMMAND_TIME, 23) => {
                    let [hour, minute, second, ..] = self.parameters;
                    self.set_time([hour, minute, second]);
                }
                _ => {}
            }
        }
    }

    /// The chip puts out the next bit of the data read from it. Clocks past the end are
    /// ignored and leave the line high.
    fn clock_fell(&mut self) {
        if self.bits < COMMAND_BITS || self.command & READ == 0 {
            return;
        }
        let position = self.bits - COMMAND_BITS;
        let byte = self.parameters.get(usize::from(position / 8));
        self.sio_output = byte.is_none_or(|byte| byte >> (position % 8) & 1 != 0);
        if byte.is_some() {
            self.bits += 1;
        }
    }

    fn begin_command(&mut self) {
        // Registers that are not modeled, and bytes past the end of one, read as ones.
        self.parameters = [0xFF; 7];
        let date_time = self.date_time();
        match self.command & !READ {
            COMMAND_RESET => {
                self.status = 0;
                self.set_date_time([0x00, 0x01, 0x01, 0, 0x00, 0x00, 0x00]);
            }
            COMMAND_STATUS => self.parameters[0] = self.status,
            COMMAND_DATE_TIME => self.parameters = date_time,
            COMMAND_TIME => self.parameters[..3].copy_from_slice(&date_time[4..]),
            _ => {}
        }
    }

    fn shown_time(&self) -> i64 {
        self.local_time.saturating_add(self.offset)
    }

    fn set_date_time(&mut self, [year, month, day, weekday, hour, minute, second]: [u8; 7]) {
        let year = from_bcd(year, 0xFF, 0..=99).unwrap_or(0);
        let month = from_bcd(month, 0x1F, 1..=12).unwrap_or(1);
        let day = from_bcd(day, 0x3F, 1..=31).unwrap_or(1);
        let weekday = from_bcd(weekday, 0x07, 0..=6).unwrap_or(0);
        let day = calendar_day(year, month, day);
        // The chip counts the days of the week on their own, so a game can pair any of them with
        // a date. Each whole calendar added keeps the date and moves the day of the week back
        // by one.
        let calendars = (day + CALENDAR_START_WEEKDAY - weekday + 3).rem_euclid(7) - 3;
        let day = day + calendars * CALENDAR_DAYS;
        let time = self.time_of_day([hour, minute, second]);
        let shown = CALENDAR_START + day * SECONDS_PER_DAY + time;
        self.change_offset(shown.saturating_sub(self.local_time));
    }

    fn set_time(&mut self, time: [u8; 3]) {
        let shown = self.shown_time().saturating_sub(CALENDAR_START).rem_euclid(SECONDS_PER_DAY);
        self.change_offset(self.offset.saturating_add(self.time_of_day(time) - shown));
    }

    fn change_offset(&mut self, offset: i64) {
        self.offset_dirty |= offset != self.offset;
        self.offset = offset;
    }

    /// Seconds since midnight of written hour, minute, and second registers.
    fn time_of_day(&self, [hour, minute, second]: [u8; 3]) -> i64 {
        let hour = if self.status & STATUS_24_HOUR != 0 {
            from_bcd(hour, 0x3F, 0..=23).unwrap_or(0)
        } else {
            let afternoon = if hour & HOUR_PM != 0 { 12 } else { 0 };
            from_bcd(hour, 0x3F, 0..=11).unwrap_or(0) + afternoon
        };
        let minute = from_bcd(minute, 0x7F, 0..=59).unwrap_or(0);
        // The chip corrects a second that does not exist one second later, to 0 with a carry
        // into the minute: what follows 59.
        let second = from_bcd(second, 0x7F, 0..=59).unwrap_or(59);
        hour * 3600 + minute * 60 + second
    }

    /// Year, month, day, day of the week, hour, minute, and second, as the registers hold them.
    fn date_time(&self) -> [u8; 7] {
        let seconds = self.shown_time().saturating_sub(CALENDAR_START);
        let days = seconds.div_euclid(SECONDS_PER_DAY);
        let second = seconds.rem_euclid(SECONDS_PER_DAY);
        let (year, month, day) = calendar_date(days.rem_euclid(CALENDAR_DAYS));
        let weekday = (days + CALENDAR_START_WEEKDAY).rem_euclid(7);
        let hour = second / 3600;
        // The PM flag reads 1 from 12 o'clock in both modes.
        let pm = if hour >= 12 { HOUR_PM } else { 0 };
        let shown_hour = if self.status & STATUS_24_HOUR != 0 { hour } else { hour % 12 };
        [
            bcd(year),
            bcd(month),
            bcd(day),
            bcd(weekday),
            bcd(shown_hour) | pm,
            bcd(second / 60 % 60),
            bcd(second % 60),
        ]
    }
}

fn set_bit(byte: &mut u8, index: u8, value: bool) {
    *byte = *byte & !(1 << index) | u8::from(value) << index;
}

/// Two-digit binary-coded decimal.
fn bcd(value: i64) -> u8 {
    (value / 10 * 16 + value % 10) as u8
}

/// Value of a written register, from the bits it has, if its data exists.
fn from_bcd(register: u8, bits: u8, range: RangeInclusive<i64>) -> Option<i64> {
    let (tens, ones) = ((register & bits) >> 4, register & bits & 0xF);
    let value = i64::from(tens) * 10 + i64::from(ones);
    (tens < 10 && ones < 10 && range.contains(&value)).then_some(value)
}

fn month_lengths(year: i64) -> [i64; 12] {
    let leap_day = i64::from(year % 4 == 0);
    [31, 28 + leap_day, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
}

/// Year (0 to 99), month, and day of a day number within the chip's calendar.
fn calendar_date(mut day: i64) -> (i64, i64, i64) {
    let mut year = 0;
    loop {
        for (month, length) in month_lengths(year).into_iter().enumerate() {
            if day < length {
                return (year, month as i64 + 1, day + 1);
            }
            day -= length;
        }
        year += 1;
    }
}

/// Day number of a date within the chip's calendar; the inverse of `calendar_date`. A day past
/// the end of its month counts as the first of the next month.
fn calendar_day(year: i64, month: i64, day: i64) -> i64 {
    let leap_days = (year + 3) / 4;
    let lengths = month_lengths(year);
    let month = month as usize - 1;
    let months: i64 = lengths[..month].iter().sum();
    year * 365 + leap_days + months + day.min(lengths[month] + 1) - 1
}
