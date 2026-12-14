// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { localTimeSeconds } from './localTime'

describe('local time for the cartridge clock', () => {
  beforeEach(() => {
    vi.stubEnv('TZ', 'America/New_York')
    return () => vi.unstubAllEnvs()
  })

  it('counts the local wall clock as if it were UTC, in winter and summer time', () => {
    // `date -u -d '2024-01-15 07:00:00' +%s` and the same for 2024-07-15 08:00:00.
    expect(localTimeSeconds(new Date('2024-01-15T12:00:00Z'))).toBe(1705302000)
    expect(localTimeSeconds(new Date('2024-07-15T12:00:00Z'))).toBe(1721030400)
  })

  it('drops the fraction of a second', () => {
    expect(localTimeSeconds(new Date('2024-01-15T12:00:00.999Z'))).toBe(1705302000)
  })
})
