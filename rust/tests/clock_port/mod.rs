//! The cartridge clock's port and the start of its serial protocol, as games drive them.

use pecten::GbaCore;

pub const DATA: u32 = 0x0800_00C4;
pub const DIRECTION: u32 = 0x0800_00C6;
pub const CONTROL: u32 = 0x0800_00C8;

// Lines of the data register.
pub const SCK: u16 = 1;
pub const SIO: u16 = 2;
pub const CS: u16 = 4;

/// Selects the chip and sends a command, most significant bit first.
pub fn begin(core: &mut GbaCore, command: u8) {
    core.memory.write_u16(CONTROL, 1);
    core.memory.write_u16(DATA, SCK);
    core.memory.write_u16(DIRECTION, SCK | SIO | CS);
    core.memory.write_u16(DATA, SCK | CS);
    for bit in (0..8).rev() {
        send_bit(core, command >> bit & 1);
    }
}

pub fn send_bit(core: &mut GbaCore, bit: u8) {
    let sio = u16::from(bit) * SIO;
    core.memory.write_u16(DATA, CS | sio);
    core.memory.write_u16(DATA, CS | sio | SCK);
}
