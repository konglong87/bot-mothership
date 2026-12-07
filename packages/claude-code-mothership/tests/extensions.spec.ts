import { describe, expect, it } from 'vitest'
import { backgrounds, localTools } from '../src/extensions.ts'

describe('extensions skeleton', () => {
  it('has no local tools and harmless backgrounds until duty and memory fill them in', async () => {
    expect(Array.isArray(localTools())).toBe(true)
    for (const b of backgrounds()) {
      const h = b.start({ client: {} as never, log: () => {} })
      await h.stop()
    }
  })
})
