import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'

/**
 * 测试规格 v1：`<仓库根>/relay-tests/<工作项>.json`（格式由演练套件和测试 bot 共同定稿，演练套件里有同一份说明 FORMAT.md）。
 * 步骤两类：api（对环境基础地址发一次 HTTP 请求）、ui（浏览器场景：do 动作 + expect 条件，条件自动等待）。
 */
const name = z.string().min(1).max(160)

export const ApiStepSchema = z.object({
  name,
  type: z.literal('api'),
  request: z.object({
    method: z.string().min(1).default('GET'),
    path: z.string().min(1),
    json: z.unknown().optional(),
    headers: z.record(z.string(), z.string()).optional()
  }),
  /** status 不写 = 只要 < 400。 */
  expect: z.object({ status: z.number().int().optional(), bodyContains: z.string().optional() }).default({})
})
export type ApiStep = z.infer<typeof ApiStepSchema>

export const DoActionSchema = z.union([
  z.object({ goto: z.string().min(1) }),
  z.object({ fill: z.object({ selector: z.string().min(1), text: z.string() }) }),
  z.object({ click: z.string().min(1) }),
  z.object({ wait: z.number().int().min(0).max(60_000) })
])
export type DoAction = z.infer<typeof DoActionSchema>

export const UiExpectSchema = z.object({
  selector: z.string().min(1),
  /** 精确等于（去首尾空白）：任一匹配元素满足即可。 */
  text: z.string().optional(),
  /** 子串：任一匹配元素满足即可。 */
  containsText: z.string().optional(),
  /** 匹配元素的个数。 */
  count: z.number().int().min(0).optional(),
  /** 自动等待上限（默认 2000 毫秒）。 */
  timeoutMs: z.number().int().min(0).max(120_000).optional()
})
export type UiExpect = z.infer<typeof UiExpectSchema>

export const UiStepSchema = z.object({
  name,
  type: z.literal('ui'),
  do: z.array(DoActionSchema).default([]),
  expect: z.array(UiExpectSchema).default([]),
  /** true = 这一步通过后截一张图留证（失败时总会截；整套通过后另有一张最终页面截图）。 */
  screenshot: z.boolean().optional()
})
export type UiStep = z.infer<typeof UiStepSchema>

export const StepSchema = z.discriminatedUnion('type', [ApiStepSchema, UiStepSchema])
export type Step = z.infer<typeof StepSchema>

export const TestSpecSchema = z.looseObject({
  version: z.number().optional(),
  workItem: z.string().optional(),
  title: z.string().optional(),
  /** 这份规格想验证什么；通过时写进产物的 verified。 */
  expectation: z.string().optional(),
  steps: z.array(StepSchema).min(1).max(100),
  verified: z.array(z.string()).optional(),
  unverified: z.array(z.string()).optional()
})
export type TestSpec = z.infer<typeof TestSpecSchema>
/** 写规格的人（文件、模型）给的原始形状：有默认值的字段可以省。 */
export type TestSpecInput = z.input<typeof TestSpecSchema>

/** 内置通用冒烟（仓库没有 `_smoke.json`、也没有工作项规格时用）：根路径能打开（< 400）。 */
export const BUILTIN_SMOKE: TestSpec = { title: '通用冒烟', steps: [{ name: '首页能打开', type: 'api', request: { method: 'GET', path: '/' }, expect: {} }] }

/** 工作项 `TOY-1.a.k3f9` 找不到自己的规格时，用第一个「.」前面的 `TOY-1`（演练里同一个 Bug 反复开工作项）。 */
export const specNames = (workItem: string): string[] => {
  const base = workItem.split('.')[0]!
  return base && base !== workItem ? [workItem, base] : [workItem]
}

export type OneSpec = { ok: true; spec: TestSpec; source: string } | { ok: false; reason: string } | { ok: 'none' }

async function readSpec(root: string, rel: string): Promise<OneSpec> {
  let raw: string
  try {
    raw = await readFile(join(root, rel), 'utf8')
  } catch {
    return { ok: 'none' }
  }
  let json: unknown
  try {
    json = JSON.parse(raw)
  } catch (error) {
    return { ok: false, reason: `${rel} 不是合法 JSON：${(error as Error).message.slice(0, 100)}` }
  }
  const p = TestSpecSchema.safeParse(json)
  if (!p.success) return { ok: false, reason: `${rel} 格式不对：${p.error.issues.slice(0, 2).map(i => `${i.path.join('.') || '(根)'} ${i.message}`).join('；')}` }
  return { ok: true, spec: p.data, source: rel }
}

/** 读仓库里的规格：`_smoke.json`（可选，每次先跑）+ 工作项自己的规格。 */
export async function loadSpecs(specRoot: string, workItem: string): Promise<{ smoke: OneSpec; item: OneSpec }> {
  if (!/^[A-Za-z0-9._-]+$/.test(workItem)) {
    const bad: OneSpec = { ok: false, reason: `工作项编号不合法：${workItem.slice(0, 40)}` }
    return { smoke: bad, item: bad }
  }
  const smoke = await readSpec(specRoot, 'relay-tests/_smoke.json')
  for (const n of specNames(workItem)) {
    const item = await readSpec(specRoot, `relay-tests/${n}.json`)
    if (item.ok !== 'none') return { smoke, item }
  }
  return { smoke, item: { ok: 'none' } }
}

export const newRand = (): string => randomBytes(5).toString('hex')

/** 字符串里的 `{{rand}}` 换成同一个随机串（每次运行一个）。 */
export function substitute<T>(value: T, rand: string): T {
  if (typeof value === 'string') return value.replaceAll('{{rand}}', rand) as T
  if (Array.isArray(value)) return value.map(v => substitute(v, rand)) as T
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, substitute(v, rand)])) as T
  return value
}
