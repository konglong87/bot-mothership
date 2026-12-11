# v1.2.0

中文 · [English](#english)

## 新增 / 改进

- **流程模板可以编辑了**（管理后台「流程模板」页，只有管理员能改）：
  - **内置模板（B 端需求、C 端需求、缺陷修复、调研评估）可以直接改**，改过的显示「已修改」，有「恢复内置」按钮（内容回到出厂写法，启用 / 停用状态不动）；内置模板不能删。**自建模板**可以新建、复制、删除。
  - **启用 / 停用**：停用后总管交计划选它会收到 `TEMPLATE_DISABLED`，`task_get` 的模板清单里也不再列出；已经在跑的任务、已经交了的计划照常。
  - **快照**：总管交计划时，把当时模板的完整内容存进计划（`plan.snapshot`）。之后模板怎么改、停用、删除，都只影响新提交的计划；旧计划的确认和派发按存下来的步骤走。
  - **服务端校验**（前端也提前提示）：编号 `[a-z0-9-]` 2～40 个字符；名称最多 40 个字，说明最多 200 个字，步骤 1～20 个且编号不重复；角色要在目录里（需求 / 设计 / 开发 / 审核），产物是合法类型，关卡只能是人工确认或自动；「要等」只能指向排在前面的步骤（所以不会有循环）；至少一个必需步骤；按仓库拆的开发步骤产物必须是 MR（MR 交出去以后由接力接手）；控制字符和不可见字符会被去掉。
  - **两个人同时改不会互相覆盖**：保存带上打开时看到的修改时间，对不上返回 409，页面提示「别人刚改过，请刷新再改」。
  - **审计**：每次改动写 `admin.settings.updated`（`section: "task-templates"`），记改前改后的摘要（名称、步骤数、是否启用、内容指纹）和理由，**不记步骤正文**。
- **「流程模板」页重做**：
  - 列表是卡片：名称、编号、「内置 / 已修改 / 自建」和「启用中 / 已停用」标签、步骤数、用过几次、最近谁在什么时候改的，再加一行小流程图（按仓库拆的步骤画成两路分叉）；按钮有编辑、复制、停用 / 启用、恢复内置（改过的内置模板）、删除（自建模板）；右上角「新建模板」。
  - 编辑页左右两栏（窄屏上下排）：左边是名称、编号、说明和步骤列表（每步：名称、编号、角色、产物、必需、关卡、按仓库拆、要等；可拖动换顺序，也有上移 / 下移 / 删除；换完顺序后不再指向前面步骤的「要等」会自动去掉并提示），右边是按「要等」分层的**实时流程图**（人工关卡用菱形和黄色标出，按仓库拆的步骤用两个示例仓库展开成两路）。哪里不合法就在那一行下面标红，还有错误不能保存。
  - 底部保存栏和「设置」页同一套：「改了 N 项 · 修改理由（可不填）· 撤销 · 保存」，保存前先确认「改前 → 改后」。
  - 亮色、暗色、窄屏都看过。

## 升级

- 没有数据库迁移（模板存在原来的 `tasks.templates` 设置里）；管理接口只加不改：`PUT /admin/v1/task-templates/:id`、`POST …/enable|disable|restore`、`DELETE …`，`GET /admin/v1/task-templates` 多返回 `builtin`、`modified`、`enabled`、`usedBy`、`updatedAt`、`updatedBy`（以及可选的角色和产物清单）。
- 只需要升级母舰；DSH 成员插件、Claude Code、Codex 没有功能变化（版本号一起升到 1.2.0）。

---

<a id="english"></a>

# v1.2.0

## New / improved

- **Flow templates are editable** (admin "Flow templates" page; admins only):
  - **Built-in templates (B-side feature, C-side feature, bug fix, research) can be edited directly.** An edited one shows "Modified" and has a "Restore built-in" button (the content goes back to the shipped version; enabled/disabled is untouched); built-in templates cannot be deleted. **Custom templates** can be created, duplicated and deleted.
  - **Enable / disable**: a disabled template is rejected when the lead bot submits a plan (`TEMPLATE_DISABLED`) and no longer listed by `task_get`; running tasks and already-submitted plans carry on.
  - **Snapshot**: when the lead bot submits a plan, the template as it was at that moment is stored inside the plan (`plan.snapshot`). Later edits, disabling or deleting only affect newly submitted plans; confirming and dispatching an old plan follow the stored steps.
  - **Server-side validation** (the page checks ahead too): id `[a-z0-9-]`, 2–40 characters; name up to 40 characters, description up to 200, 1–20 steps with unique ids; the role must be in the catalog (requirement / design / dev / review), the artifact a valid type, the gate human or auto; "after" may only point at earlier steps (so there are no cycles); at least one required step; a per-repository dev step must produce an MR (the relay takes over once the MR is handed in); control and invisible characters are stripped.
  - **Two admins editing at once cannot overwrite each other**: a save carries the modification time it opened with; a mismatch returns 409 and the page says someone else just changed it, please refresh.
  - **Audit**: every change writes `admin.settings.updated` (`section: "task-templates"`) with a before/after summary (name, step count, enabled, content fingerprint) and the reason, **never the step text**.
- **The "Flow templates" page is redone**:
  - The list is cards: name, id, "Built-in / Modified / Custom" and "Enabled / Disabled" tags, step count, usage count, who changed it last and when, plus a one-line flow diagram (per-repository steps fork into two paths); buttons for edit, duplicate, disable / enable, restore built-in (modified built-ins) and delete (custom templates); "New template" at the top right.
  - The editor has two columns (stacked on narrow screens): on the left the name, id, description and the step list (per step: name, id, role, artifact, required, gate, per-repository, "after"; drag to reorder, or use up / down / delete; after reordering, "after" entries that no longer point at earlier steps are dropped with a notice), on the right a **live flow diagram** layered by "after" (human gates are diamonds in yellow, per-repository steps fork into two sample repositories). Whatever is invalid is marked red under its row and saving is blocked while any error remains.
  - The bottom save bar matches the Settings page: "N changed · reason (optional) · Undo · Save", with a before → after confirmation before saving.
  - Checked in light, dark and narrow layouts.

## Upgrading

- No database migration (templates live in the existing `tasks.templates` setting); admin API additions only: `PUT /admin/v1/task-templates/:id`, `POST …/enable|disable|restore`, `DELETE …`; `GET /admin/v1/task-templates` now also returns `builtin`, `modified`, `enabled`, `usedBy`, `updatedAt`, `updatedBy` (and the role and artifact catalogs).
- Only the mothership needs upgrading; the DSH member plugin, Claude Code and Codex have no functional change (their version numbers move to 1.2.0 together).
