import { describe, expect, it } from 'vitest'
import { CAPABILITY_DESCRIPTION } from '../src/dsfiles.ts'

describe('capability description', () => {
  it('tells the bot to show `readable` to people and paste the original JSON only on request', () => {
    expect(CAPABILITY_DESCRIPTION).toContain('readable')
    expect(CAPABILITY_DESCRIPTION).toContain('原文 / JSON')
  })
})
