import { defineConfig } from 'vitest/config'

export default defineConfig({ test: { include: ['tests/**/*.spec.mjs'], environment: 'jsdom', testTimeout: 20000 } })
