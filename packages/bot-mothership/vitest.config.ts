import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    testTimeout: 20000,
    projects: [
      { test: { name: 'server', include: ['tests/**/*.spec.ts', 'examples/**/tests/*.spec.ts'], testTimeout: 20000 } },
      { test: { name: 'admin-ui', include: ['admin-ui/tests/**/*.spec.mjs'], environment: 'jsdom', testTimeout: 20000 } }
    ]
  }
})
