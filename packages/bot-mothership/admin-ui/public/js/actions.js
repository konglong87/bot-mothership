/** 写操作的共用流程：弹窗确认（需要的话先输入确认文字）→ 调接口 → 提示 → 刷新总览数字。 */

export const reasonField = ({ required = false, value, label = '理由', hint } = {}) => ({
  name: 'reason',
  label: required ? label : `${label}（可不填）`,
  type: 'textarea',
  required,
  minLength: required ? 2 : undefined,
  value,
  hint
})

/**
 * @returns Promise<{ result } | null>  取消是 null
 * path / buildBody 可以是函数（拿到表单的值）；success 可以是函数（拿到接口的返回）。
 */
export async function runAction(ctx, { title, intro, content, fields, confirmLabel, danger, typeToConfirm, path, method = 'post', buildBody, success }) {
  const done = await ctx.openDialog({
    title,
    intro,
    content,
    fields,
    confirmLabel,
    danger,
    typeToConfirm,
    submit: values => {
      const p = typeof path === 'function' ? path(values) : path
      return method === 'delete' ? ctx.api.delete(p) : ctx.api[method](p, buildBody ? buildBody(values) : values)
    }
  })
  if (!done) return null
  ctx.toast(typeof success === 'function' ? success(done.result) : success)
  ctx.refreshOverview()
  return done
}

/** 只传理由的请求体：不填理由就不带。 */
export const reasonBody = values => (values.reason ? { reason: values.reason } : {})
