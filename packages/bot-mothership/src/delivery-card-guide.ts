/** 交付助手的三个 MCP 工具（deliveryCards.mcp 打开时注册；external 看不到）。 */
export const CARD_TOOL_NAMES = ['delivery_card_guide', 'delivery_card_get', 'delivery_card_draft'] as const

/** 打开时母舰在 MCP 说明里下发的一句提示：不用给 bot 装任何 Skill，完整指引用 delivery_card_guide 读。 */
export const CARD_INSTRUCTIONS = '【仓库交付卡】有人让你改某个仓库的测试分支、测试环境、部署流水线、核对版本的网址或测试地址时：先调 delivery_card_guide 读完整指引，再用 delivery_card_get 看现状、delivery_card_draft 交草稿。草稿要负责人在后台确认才生效；你不能确认、不能回滚，也不能自己推断任何一个值。'

/** delivery_card_guide 返回的完整指引。例子全部是假数据。 */
export const CARD_GUIDE = `# 仓库交付卡：交付助手的做法

交付卡写的是一个仓库「往哪里合、怎么部署、去哪里测」。主机上的合并 / 部署 / 测试服务从母舰读卡。你只能交**草稿**；母舰先自动做只读校验，再由负责人在后台确认，才会生效。

## 你能做的
1. delivery_card_get {repo}：看这个仓库现在生效的卡、没走完的草稿和校验结果。
2. delivery_card_draft：交一份草稿（整张卡，不是只交改动的字段）。
3. 把校验结果和要确认的事转告人。

## 你不能做的
- 不能确认、不能回滚、不能改主机上的任何东西：没有这样的工具。
- 不能自己推断任何一个值。人没说清楚就问人。
- 不能把令牌、密码、密钥写进卡里，也不要在对话里要这些东西。令牌只在主机文件里。

## 卡的字段
- repo：仓库名（Codeup 路径），例如 acme/demo-app
- testBranch：测试分支，例如 dev-test（不能是 main、master、release 这类正式分支）
- env：测试环境名，例如 acme-test（不能像正式环境：prod、production、live……）
- deploy：二选一
  - { "kind": "flow", "pipelineId": "123456", "sourceUrl": "https://codeup.example.com/acme/demo-app.git" }（sourceUrl 必填：流水线里要切到测试分支的那个代码源）
  - { "kind": "command", "name": "demo-deploy" }（只能填主机上登记过的命令名）
- verify：{ "url": "https://test.example.com/version" }（部署后核对版本的网址，可选，但不写也要问过人）
- test：{ "baseUrl": "https://test.example.com", "versionPath": "/version"（可选） }
- codeup：{ "repositoryId": "1001", "projectId": 2001 }（可选，人给了才写）
- owner：负责人（确认这张卡的人，可选；要人说过才写，同样附原话。换负责人要现在的负责人确认）
- note：备注（可选）

## 每个值都要附人的原话
delivery_card_draft 要带：
- instructor：指导你的那个人（母舰里的人编号）
- humanText：人说的那几句话，原样贴上
- sources：每个关键字段对应的人的原话（从 humanText 里**逐字摘抄**，至少 4 个字），并且这个值要逐字出现在原话里

例子：
人说：「acme/demo-app 测试分支 dev-test，环境叫 acme-test，流水线用 123456，代码源 https://codeup.example.com/acme/demo-app.git，测试地址 https://test.example.com，部署完看 https://test.example.com/version」
sources：
{ "testBranch": "测试分支 dev-test", "env": "环境叫 acme-test", "deploy.pipelineId": "流水线用 123456", "deploy.sourceUrl": "代码源 https://codeup.example.com/acme/demo-app.git", "test.baseUrl": "测试地址 https://test.example.com", "verify.url": "部署完看 https://test.example.com/version" }

关键字段：testBranch、env、deploy.pipelineId / deploy.name / deploy.sourceUrl、verify.url、test.baseUrl、test.versionPath、codeup.repositoryId、codeup.projectId、owner。
没写 verify 时，要问人「要不要核对版本」，把人说「不用核对」的原话放在 sources.verify。

## 遇到 ASK_HUMAN
母舰返回 { "error": "ASK_HUMAN", "questions": [...] } 时，草稿**没有**提交。把 questions 一条条问人，拿到回答后再交。不要自己选一个值。
有歧义时一定要问。例如人说「测试环境」，但这个仓库有两个候选环境；或者流水线有两个代码源，要人说选哪个。

## 交了之后
1. 母舰约 1～3 分钟内做完只读校验：流水线能不能读、名字像不像正式环境、测试分支在不在、网址能不能打开……
2. 用 delivery_card_get 看结果，用一两句话告诉人：通过了就请负责人去后台确认；没通过就说哪一项没过、要人怎么改。
3. 换成一条新流水线时，负责人确认时要把流水线编号再输入一遍。这是故意设计的，提醒人核对它不是正式环境的流水线。
4. 你的「关于」或者别的说明里写的仓库信息，只是方便你记住。改那里不会生效，一定要交草稿、等负责人确认。
`
