// "Build": syntax-check the sources and copy them to dist/. A syntax error fails the build (that is the "does not compile" case).
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, rmSync } from 'node:fs'

for (const file of ['server.js', 'public/app.js']) {
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' })
  } catch (error) {
    console.error(`build failed: ${file}\n${error.stderr?.toString() ?? error.message}`)
    process.exit(1)
  }
}
rmSync('dist', { recursive: true, force: true })
mkdirSync('dist', { recursive: true })
cpSync('server.js', 'dist/server.js')
cpSync('public', 'dist/public', { recursive: true })
console.log('build ok')
