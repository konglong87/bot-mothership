import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { detectVersions } from '../src/versions.ts'

const dirs: string[] = []
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'versions-test-'))
  dirs.push(d)
  return d
}
const pkg = (dir: string, name: string, version: unknown) => {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, version }))
}

describe('自动取 DSH 和 ds-bot 的版本号', () => {
  it('DSH：从启动脚本往上找 @deepseek-ai/dsh 的 package.json（符号链接也行）', () => {
    const root = tmp()
    pkg(join(root, 'lib', 'node_modules', '@deepseek-ai', 'dsh'), '@deepseek-ai/dsh', '0.2.1-rc.3')
    mkdirSync(join(root, 'lib', 'node_modules', '@deepseek-ai', 'dsh', 'dist'), { recursive: true })
    const script = join(root, 'lib', 'node_modules', '@deepseek-ai', 'dsh', 'dist', 'cli.js')
    writeFileSync(script, '')
    mkdirSync(join(root, 'bin'))
    symlinkSync(script, join(root, 'bin', 'dsh'))
    expect(detectVersions({ argv1: script, pluginDir: root }).dsh).toBe('0.2.1-rc.3')
    expect(detectVersions({ argv1: join(root, 'bin', 'dsh'), pluginDir: root }).dsh).toBe('0.2.1-rc.3')
  })

  it('ds-bot：插件装在 profile 的 node_modules 里时，读它旁边的 ds-bot', () => {
    const root = tmp()
    const profile = join(root, 'profiles', 'web')
    pkg(join(profile, 'node_modules', 'ds-bot'), 'ds-bot', '0.4.3')
    mkdirSync(join(profile, 'node_modules', 'dsh-plugin-mothership', 'lib'), { recursive: true })
    expect(detectVersions({ argv1: undefined, pluginDir: join(profile, 'node_modules', 'dsh-plugin-mothership', 'lib') }).dsBot).toBe('0.4.3')
  })

  it('ds-bot：插件是 link 装的（在别处）时，退而读 DS Bot 数据目录旁边 profiles/ 里的', () => {
    const root = tmp()
    pkg(join(root, 'profiles', 'desktop', 'node_modules', 'ds-bot'), 'ds-bot', '0.4.3')
    const elsewhere = tmp()
    expect(detectVersions({ pluginDir: elsewhere, dsHome: join(root, 'bot') }).dsBot).toBe('0.4.3')
  })

  it('取不到、名字不对、版本不是文字：都是 null，不抛错', () => {
    const root = tmp()
    pkg(join(root, 'a'), 'something-else', '9.9.9')
    pkg(join(root, 'b', 'node_modules', 'ds-bot'), 'ds-bot', 42)
    expect(detectVersions({ argv1: join(root, 'a', 'x.js'), pluginDir: join(root, 'b'), dsHome: join(root, 'none', 'bot') })).toEqual({ dsh: null, dsBot: null })
  })
})
