import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const tmp = (): string => mkdtempSync(join(tmpdir(), 'cxm-'))
export const at = (dir: string, ...p: string[]): string => join(dir, ...p)

/** 一份像样的用户 config.toml：注释、自定义模型提供方、嵌套表、数组、内联表。里面没有任何真实密钥。 */
export const SAMPLE_CONFIG = `# Codex 配置（用户自己写的）
model = "gpt-x"           # 行尾注释
model_provider = "custom"
approval_policy = "on-request"

[model_providers.custom]
name = "My gateway"
base_url = "https://gateway.example.test/v1"
env_key = "MY_GATEWAY_KEY"
wire_api = "responses"

[projects."/Users/me/work"]
trust_level = "trusted"

# 另一个 MCP 服务
[mcp_servers.docs]
command = "npx"
args = ["-y", "docs-mcp"]
env = { LOCAL = "1" }

[features]
hooks = true
`
