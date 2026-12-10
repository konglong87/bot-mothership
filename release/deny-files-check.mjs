// 发版包里不能有任何叫 deny-words* 或 forbidden-words* 的文件：敏感词表只留在本机，不进仓库、安装包、Release。
// （deny-words.txt 是总的清单，forbidden-words.txt 是需求门禁那份旧入口，leak-check 两个都读。）
import { execFileSync } from 'node:child_process'

/** 从一串路径里找出文件名以 deny-words 或 forbidden-words 开头的（不区分大小写）。 */
export const findDenyFiles = names => names.filter(n => /^(?:deny|forbidden)-words/iu.test(String(n).split('/').filter(Boolean).at(-1) ?? ''))

/** 检查 tgz / zip 里的文件名；有就抛错（只写包名和条目个数，不列词表内容）。 */
export function assertNoDenyFiles(archive) {
  const names = archive.endsWith('.zip') ? execFileSync('unzip', ['-Z1', archive], { encoding: 'utf8' }).split('\n') : execFileSync('tar', ['-tzf', archive], { encoding: 'utf8' }).split('\n')
  const found = findDenyFiles(names)
  if (found.length) throw new Error(`${archive.split('/').at(-1)} 里有 ${found.length} 个叫 deny-words* 或 forbidden-words* 的文件：敏感词表只能留在本机，不能进安装包`)
}
