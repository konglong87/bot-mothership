import { createApp } from './app.js'

// 页面在 /admin/，接口在 /admin/v1/：用相对地址，所以挂到别的前缀下也能用。
const apiBase = new URL('v1/', document.baseURI).href
createApp({ root: document.getElementById('app'), apiBase }).start()
