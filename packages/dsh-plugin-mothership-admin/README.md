# dsh-plugin-mothership-admin

中文 · [English](README.en.md)

**可选**的 DSH 插件：在管理员自己的 DSH 侧栏加一个「母舰管理后台」入口，打开你配置好的 [bot-mothership](../bot-mothership/README.md) 管理页面（`/admin/`）——默认在新窗口打开，也可以嵌在面板里。只有管理员需要装；普通成员用 `dsh-plugin-mothership` 就够了。

> 状态：试点版本（0.8.8）。通过插件市场索引或 GitHub 安装；npm（按名字安装）即将提供。

## 版本要求

DSH 0.2.1-rc.3（验证过的版本）；母舰 `bot-mothership`（同仓库，建议用同一个版本，现在 0.8.8）；Node ≥ 22.19。

## 安装

**最快的装法**：在 DSH「发现」页添加索引 `https://raw.githubusercontent.com/konglong87/bot-mothership/main/market/index.json`，或者 `dsh plugin --profile <profile> add 'github:konglong87/bot-mothership#path:/packages/dsh-plugin-mothership-admin'`。下面是从源码构建安装的步骤。


```bash
cd packages/dsh-plugin-mothership-admin
pnpm install && pnpm pack                       # 得到 dsh-plugin-mothership-admin-0.8.8.tgz（没有构建步骤，纯 JavaScript）
dsh plugin --profile <profile> add file:$(pwd)/dsh-plugin-mothership-admin-0.8.8.tgz
```

装好后 profile 里多了一行 `mothership-admin`（默认关闭）。在 `~/.dsh/profiles/<profile>/cordis.patch.yml` 里打开并填地址（覆盖 bundle 插入的那一行，不是 `insert`）：

```yaml
- id: mothership-admin
  disabled: false
  config:
    adminUrl: https://mothership.example.com/admin/   # 母舰管理页面的地址（只接受 http / https，不能带账号密码）
    embed: false                                       # true = 嵌在面板里；默认 false = 新窗口打开
```

重启（或热加载）后，侧栏出现「母舰管理后台」。点开：显示地址和「在新窗口打开」按钮；在管理页面里用**管理员令牌**登录（`bot-mothership admin token create --name <你的名字>` 发的）。

不想改配置也行：没写 `adminUrl` 时，面板会让你在页面里输入一次地址，记在这个浏览器的 localStorage 里（只对这个浏览器有效）。

## 嵌入模式

`embed: true` 把管理页面放进面板的 iframe 里。默认母舰**不允许**被任何网页嵌入（`frame-ancestors 'none'`，防点击劫持），所以要在母舰的配置里明确允许 DSH 页面的来源：

```json
{ "mothership": { "adminFrameAncestors": ["http://127.0.0.1:3911"] } }
```

来源写 DSH 网页的 `协议://主机:端口`（你用哪个地址打开 DSH 就写哪个）。改了母舰配置要重启母舰。页面一直空白就是没允许，或者用「在新窗口打开」。嵌入时 iframe 带 `sandbox`（`allow-scripts allow-same-origin allow-forms allow-popups`）和 `no-referrer`。

## 它怎么工作

- **Host 一半**（`index.js`）：DSH 不会把插件那一行的 `config` 交给浏览器那一半，所以 Host 在 `/plugins-config/mothership-admin.json` 上发布两个设置（`adminUrl`、`embed`；地址先校验，不合法就是 `null`）。这条路由只读、没有秘密。
- **浏览器一半**（`client.js`，纯 JavaScript，无构建）：往 `sidebar.panellist` 注册入口、往 `main` 注册面板；面板读上面的路由，决定显示新窗口按钮还是 iframe。新窗口用 `noopener,noreferrer` 打开。
- 令牌**不经过这个插件**：管理员令牌只在母舰管理页面里输入，插件和 DSH 看不到。

## 测试

```bash
pnpm install
pnpm test          # 18 个：浏览器那一半（jsdom）、Host 路由、DSH 准入检查、包的声明
pnpm typecheck     # 语法检查（node --check）
```

另外在真实 DSH 0.2.1-rc.3 的临时 profile 里验证过：侧栏出现入口、Host 路由返回配置、面板读到配置并嵌入了本机母舰的管理页面。

## 安全说明

- 地址只接受 `http(s)://`，拒绝 `javascript:` 和带账号密码的地址（Host 和浏览器两边都校验）。
- 0.4.1 起，插件在 Host 上注册的那一条配置路由会先问 DSH 自己的请求准入检查（`connection.requestRejection` / `connection.admit`）：没登录 401，来源不对 403，检查本身出错也按拒绝处理；DSH 没有这个服务时（无界面的 profile）只剩路由原有的方法检查。
- 插件不保存、不转发任何令牌；嵌入模式需要母舰明确放行来源，默认不放行。
- 新窗口用 `noopener,noreferrer`；iframe 带 `sandbox` 和 `referrerpolicy=no-referrer`。

## 已知限制

- 只验证过 DSH 0.2.1-rc.3；界面插件的插槽名（`sidebar.panellist`、`main`）是 DSH 内部约定，升级 DSH 前请重新验证。
- 外观只用了少量主题变量（带回退颜色），在深色主题下可能和原生页面略有差别。
- 只支持一个母舰地址；没有「登录状态」显示，登录在管理页面里完成。
- 嵌入模式下，跨站（DSH 和母舰不是同一个站点）时浏览器可能隔离管理页面的 localStorage，每次可能需要重新登录。

## 请上游（DSH）补的接口清单

1. **把 `cordis.patch.yml` 里插件那一行的 `config` 交给浏览器那一半**（现在要 Host 另开一条路由转发）。
2. **插件可以声明「侧栏入口 + 外部页面」**（一个声明式的「打开链接 / 嵌入网页」面板），不用每个插件自己写一遍插槽注册。
3. 文档化 `sidebar.panellist` / `main` 插槽的稳定性承诺。
