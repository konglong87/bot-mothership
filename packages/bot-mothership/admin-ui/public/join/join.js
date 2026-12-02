// /join 页：「复制这个链接」按钮（没有这个脚本时，链接框里的链接也能手动选中复制）
const button = document.getElementById('copy')
const input = document.getElementById('link')
if (button && input) {
  const done = () => {
    button.textContent = '已复制 ✓'
    setTimeout(() => {
      button.textContent = '复制这个链接'
    }, 2000)
  }
  const fallback = () => {
    input.focus()
    input.select()
    try {
      if (document.execCommand('copy')) return done()
    } catch {}
    button.textContent = '复制不了，请手动选中后复制'
  }
  button.addEventListener('click', () => {
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(input.value).then(done, fallback)
    else fallback()
  })
  input.addEventListener('focus', () => input.select())
}
