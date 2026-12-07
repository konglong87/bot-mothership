import { runCli } from './cli.ts'

// 打包成单个文件（dist/mothership-codex.mjs）时的入口。
process.exit(await runCli(process.argv.slice(2)))
