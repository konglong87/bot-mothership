import { runCli } from './cli.ts'

// 打包成单个文件（dist/mothership-cc.mjs）时的入口：插件的 hooks 和 .mcp.json 用 `node` 直接跑它，不需要先 npm install。
process.exit(await runCli(process.argv.slice(2)))
