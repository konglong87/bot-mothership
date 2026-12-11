import { z } from 'zod'

/**
 * 品牌：团队想让 bot 和管理后台里叫什么、长什么样。放在配置文件的 `mothership.branding` 下，四项都可以不填。
 *
 *   "mothership": { "branding": { "name": "星河协作台", "botTerm": "数字员工", "logoUrl": "https://example.com/logo.png", "color": "#7a5cc9" } }
 *
 * - name：后台页面标题和左上角的名字；botTerm：插件对话里「bot」的叫法；
 * - logoUrl：https 链接，或 ≤ 64 KB 的 data:image（png / jpeg / webp / svg）；
 * - color：后台的主色调，#rgb 或 #rrggbb。
 */
/** 控制字符，以及方向符、零宽字符这类不可见的格式字符（Unicode Cc / Cf，加上行分隔符），写法和面板的 oneLine 一致。 */
const NoControl = (s: string) => !/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(s)
export const BrandingSchema = z
  .object({
    name: z.string().trim().min(1).max(40).refine(NoControl, '不能含控制字符或不可见的方向符、零宽字符'),
    botTerm: z.string().trim().min(1).max(20).refine(NoControl, '不能含控制字符或不可见的方向符、零宽字符'),
    logoUrl: z
      .string()
      .trim()
      .max(70_000)
      .refine(v => /^https:\/\/[^\s'"<>]+$/i.test(v) || /^data:image\/(png|jpeg|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/.test(v), '要是 https 链接，或 data:image（png / jpeg / webp / svg）的 base64'),
    color: z
      .string()
      .trim()
      .regex(/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/, '颜色写成 #rgb 或 #rrggbb')
  })
  .partial()
  .strict()
export type Branding = z.infer<typeof BrandingSchema>

/** 读配置里的 branding；没配置是空对象。不合法就报错（启动时就该发现，不要静默丢掉）。 */
export function parseBranding(raw: unknown): Branding {
  const parsed = BrandingSchema.safeParse(raw ?? {})
  if (!parsed.success) throw new Error(`branding 配置不合法：${parsed.error.issues.map(i => `${i.path.join('.') || '(根)'}：${i.message}`).join('；')}`)
  return Object.fromEntries(Object.entries(parsed.data).filter(([, v]) => v !== undefined)) as Branding
}

/** 管理页面的内容安全策略只放行自己和 data:；logoUrl 是 https 时，要把它的来源加进 img-src。 */
export const logoOrigin = (b: Branding): string | undefined => (b.logoUrl && /^https:/i.test(b.logoUrl) ? new URL(b.logoUrl).origin : undefined)
