//! Synthetic cartridges for the integration tests.

/// The valid header of a vendored MIT test ROM, followed by an ARM program. The header's entry
/// branch jumps to 0xC0, where the program starts.
pub fn arm_rom(program: &[u32]) -> Vec<u8> {
    let mut rom = include_bytes!("../fixtures/gba-tests/arm.gba")[..0xC0].to_vec();
    rom.extend(program.iter().flat_map(|opcode| opcode.to_le_bytes()));
    rom
}
