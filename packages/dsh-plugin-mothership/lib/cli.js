import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { defaultDirs, tokenReader } from "./config.js";
import { DsBotClient } from "./dsbot.js";
import { addMcpCapability, defaultSecretName, dsHostRunning, findBotInState, hasCapability, listBotsInState, readSecretValue, writeSecret } from "./dsfiles.js";
import { uniqueCapability } from "./connect.js";
import { LoginError, deviceLogin } from "./login.js";
import { MothershipClient } from "./mothership.js";
import { avatarHash, loginProfile, readLocalProfile } from "./profile.js";
import { fetchAll, replayRows } from "./personal-memory.js";
import { SettingsInputError, describeSettings, parseAssignments } from "./settings.js";
import { PluginStore } from "./store.js";
import { HttpFailure } from "./types.js";
export const USAGE = `用法：mothership-plugin <命令> [参数]

命令：
  login   --bot <本机 bot> [--as <母舰 bot id>] [--name <名字>] [--role <角色>] [--description <说明>]   设备码登录：打印登录码，等管理员在母舰上批准；令牌直接存进插件凭据文件和 DS Bot Secrets，不显示；接入结果记进 <状态目录>/connections/（和「接入母舰」页面同一个存储，运行时靠它连，不用再写配置里的 bindings）。
          名字、头像、说明默认取 DS Bot 里这个 bot 的（头像是上传过的图且 ≤64 KB 才带），--name / --description 可覆盖；--role 必须是母舰角色清单里的（填错会列出可选项）
  settings get [--bot <本机 bot>]                                       看收发设置（谁能在名录里看到、在线状态、谁能给你的 bot 发消息、联系请求），每项说明对方会看到什么
  settings set [--bot <本机 bot>] 项=值 …                                改收发设置，例：settings set accept=dnd dndUntil=18:00 ；项：directory presence accept allowlist contactRequests dndUntil（值见 README）
  role-request <角色> --bot <本机 bot> [--reason <理由>]               申请换角色（要管理员批准，因为角色影响「按角色交接给谁」）
  setup   [--bot <本机 bot>]                                          给 bot 挂上母舰的远程 MCP 能力、把令牌放进 Secrets。要在 DSH 停着时运行（DS Bot 的本机 API 不能写能力）
  status  [--bot <本机 bot>]                                          看各绑定的状态（令牌有效期、Secret、能力、DSH 是否在跑）；不显示令牌
  restore --bot <本机 bot> [--target <DS Bot 里的 bot>] [--force]     新电脑上从母舰取回这个 bot 的个人记忆，通过 DS Bot 本机 API 回放（要 DSH 在跑；目标 bot 非空要加 --force）
  logout  --bot <本机 bot>                                            删掉本机的凭据（令牌在母舰那边仍然有效，要作废请管理员吊销）

通用参数：
  --mothership <地址>           母舰地址（或环境变量 MOTHERSHIP_URL；已登录的绑定会记着）
  --state-dir <目录>            插件状态目录（默认 $DSH_HOME/mothership，没设 DSH_HOME 就是 ~/.dsh/mothership）
  --ds-home <目录>              DS Bot 数据目录（默认 $DSH_HOME/bot）
  --ds-api <地址>               DS Bot 本机 API（默认 http://127.0.0.1:17830）
  --ds-token-file <文件>        DS Bot 本机 API 令牌文件（默认 <状态目录>/ds-bot-api.token）；或 --ds-token-env <环境变量名>
  --token-secret <名字>         令牌在 Secrets 里的名字（默认 MOTHERSHIP_TOKEN_<母舰 bot id 大写>）
  --name <名字>                 login 时带给母舰名录的名字（默认取 DS Bot 里这个 bot 的名字；--display 是老写法，一样）
  --role <角色>                 login 时想要的角色 key（管理员批准时可以改）
  --reason <理由>               role-request 的理由
  --description <说明>          login 时带给母舰名录的「说明」（默认取 DS Bot 里这个 bot 的角色说明）
  --capability <名字>           能力名 = 模型看到的工具前缀 mcp__<名字>__*（默认：第一个接入的 bot 叫 mothership，之后的叫 ms-<母舰 bot id>，一个 DS Bot 里能力名不能重复）
`;
const VERSION = (() => {
    try {
        return JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
    }
    catch {
        return '0.0.0';
    }
})();
export async function runCli(argv, io = {}) {
    const { out, err, env, ...rest } = { out: console.log, err: console.error, env: process.env, ...io };
    let parsed;
    try {
        parsed = parseArgs({
            args: argv,
            allowPositionals: true,
            options: {
                bot: { type: 'string' },
                as: { type: 'string' },
                display: { type: 'string' },
                name: { type: 'string' },
                role: { type: 'string' },
                reason: { type: 'string' },
                description: { type: 'string' },
                target: { type: 'string' },
                mothership: { type: 'string' },
                'state-dir': { type: 'string' },
                'ds-home': { type: 'string' },
                'ds-api': { type: 'string' },
                'ds-token-file': { type: 'string' },
                'ds-token-env': { type: 'string' },
                'token-secret': { type: 'string' },
                capability: { type: 'string' },
                force: { type: 'boolean' },
                help: { type: 'boolean', short: 'h' }
            }
        });
    }
    catch (error) {
        err(`参数错误：${error.message}\n\n${USAGE}`);
        return 2;
    }
    const { values, positionals } = parsed;
    const cmd = positionals[0];
    if (values.help || !cmd) {
        out(USAGE);
        return cmd || values.help ? 0 : 2;
    }
    const str = (k) => values[k];
    const dirs = defaultDirs(env, { ...(str('state-dir') ? { stateDir: str('state-dir') } : {}), ...(str('ds-home') ? { dsHome: str('ds-home') } : {}) });
    const need = (k) => {
        const v = str(k);
        if (!v)
            throw new UsageError(`缺少参数 --${k}`);
        return v;
    };
    const makeDs = () => {
        const apiToken = tokenReader(str('ds-token-env') ? { env: str('ds-token-env') } : { file: str('ds-token-file') ?? join(dirs.stateDir, 'ds-bot-api.token') }, env);
        return new DsBotClient({ apiUrl: (str('ds-api') ?? 'http://127.0.0.1:17830').replace(/\/+$/, ''), apiToken, ...(rest.fetch ? { fetch: rest.fetch } : {}) });
    };
    const motherUrl = (c) => {
        const url = str('mothership') ?? env.MOTHERSHIP_URL ?? c?.mothershipUrl;
        if (!url)
            throw new UsageError('缺少母舰地址：--mothership <地址> 或环境变量 MOTHERSHIP_URL');
        return url;
    };
    /** 把令牌放进 DS Bot Secrets、给 bot 挂母舰能力。能做多少做多少，没做的写明原因和下一步。 */
    async function applyToDsBot(c, store) {
        const secretName = str('token-secret') ?? defaultSecretName(c.motherBotId);
        const capability = str('capability') ?? store.loadConnection(c.localBotId)?.capability ?? 'mothership'; // 没指定就用 login 时记下的（一个 DS Bot 里每个 bot 的能力名不同）
        const saved = store.loadLocalId(c.localBotId);
        let bot = (saved ? findBotInState(dirs.dsHome, saved) : undefined) ?? findBotInState(dirs.dsHome, c.localBotId);
        if (!bot) {
            try {
                bot = await makeDs().resolveBot(c.localBotId);
            }
            catch {
                /* 下面报 */
            }
        }
        if (!bot) {
            err(`找不到本机 bot「${c.localBotId}」：${dirs.dsHome}/state.json 里没有，DS Bot 本机 API 也问不到。令牌已经存好，建好 bot（或启动 DSH）后再运行 setup`);
            return false;
        }
        store.saveLocalId(c.localBotId, bot.id); // 记下 DS Bot 里的 id：以后成员改了名字，插件还认得
        let ok = true;
        const w = writeSecret(dirs.dsHome, { name: secretName, value: c.token, botId: bot.id, purpose: `母舰 bot ${c.motherBotId} 的访问令牌（由母舰插件管理，请勿手动改）` }, rest.now);
        if (w.ok)
            out(w.changed ? `令牌已写入 DS Bot 的 Secrets：${secretName}（只有 bot「${bot.name}」能用，模型看不到值）` : `Secrets 里的 ${secretName} 已经是最新的`);
        else {
            ok = false;
            err(`没能把令牌放进 Secrets：${w.detail}`);
        }
        if (dsHostRunning(dirs.dsHome, rest.now)) {
            ok = false;
            out(`DSH 正在运行，现在不能给 bot 挂母舰的 MCP 能力（DS Bot 的本机 API 没有改能力的接口，state.json 要在 DSH 停着时才能改）。\n停掉 DSH 后运行：mothership-plugin setup --bot ${c.localBotId}${str('state-dir') ? ` --state-dir ${str('state-dir')}` : ''}${str('ds-home') ? ` --ds-home ${str('ds-home')}` : ''}`);
        }
        else {
            const cap = addMcpCapability(dirs.dsHome, { name: capability, url: `${c.mothershipUrl}/mcp`, secretName, bot: bot.id }, rest.now);
            if (cap.ok)
                out(cap.changed ? `已给 bot「${cap.botName}」挂上母舰能力「${capability}」（streamable-http → ${c.mothershipUrl}/mcp，令牌用 \${DSH_SECRET_${secretName}} 引用）；启动 DSH 后生效` : `bot「${cap.botName}」已经有母舰能力「${capability}」`);
            else {
                ok = false;
                err(`没能挂上母舰能力：${cap.reason}`);
            }
        }
        return ok;
    }
    try {
        const store = new PluginStore(dirs.stateDir, rest.now ? () => new Date(rest.now()) : undefined);
        if (cmd === 'login') {
            const bot = need('bot');
            const mothership = new MothershipClient({ url: motherUrl(store.loadCredentials(bot)), ...(rest.fetch ? { fetch: rest.fetch } : {}) });
            // 名录资料：名字 / 头像 / 说明默认取 DS Bot 里这个 bot 的，--name / --description 覆盖；--role 先用母舰的角色清单校验
            const local = readLocalProfile(dirs.dsHome, bot);
            const profile = loginProfile({ local, fallbackName: bot, name: str('name') ?? str('display'), description: str('description'), role: str('role') });
            if (profile.role) {
                const bad = await checkRole(mothership, profile.role);
                if (bad) {
                    err(bad);
                    return 2;
                }
            }
            const description = profile.description ?? '';
            out(`带给母舰的资料：名字「${profile.displayName}」；头像 ${profile.avatar ? `有（${Math.ceil(profile.avatar.length / 1024)} KB）` : `不带（${local?.avatarNote ?? '在 DS Bot 里没找到这个 bot'}）`}；说明 ${description ? `「${description}」` : '无'}${profile.role ? `；想要的角色 ${profile.role}` : ''}`);
            const controller = new AbortController();
            const onSigint = () => controller.abort();
            process.once('SIGINT', onSigint);
            try {
                // 母舰的 device/start 只收 ASCII 的 localBotId（它只是名录里的标签）：bot 叫中文名字时改发 DS Bot 里的 bot id（没有就用名字的短哈希）
                const remoteLocalId = /^[A-Za-z0-9._-]{1,64}$/.test(bot) ? bot : (() => { const id = findBotInState(dirs.dsHome, bot)?.id; return id && /^[A-Za-z0-9._-]{1,64}$/.test(id) ? id : `bot-${createHash('sha256').update(bot).digest('hex').slice(0, 8)}`; })();
                const c = await deviceLogin({ mothership, store, localBotId: bot, remoteLocalId, displayName: profile.displayName, profile, ...(str('as') ? { wantBotId: str('as') } : {}), ...(description ? { description } : {}), client: { name: 'bot-team-dsh-mothership', version: VERSION }, print: out, signal: controller.signal, ...(rest.sleep ? { sleep: rest.sleep } : {}), ...(rest.now ? { now: rest.now } : {}) });
                out(`登录成功：母舰 bot「${c.motherBotId}」，主人 ${c.owner}，角色 ${c.role}，信任等级 ${c.trust}，令牌有效期到 ${c.expiresAt ?? '不过期'}`);
                out(`令牌已保存到 ${join(dirs.stateDir, 'bindings')}（0600），没有显示。`);
                if (local) {
                    // 记下此刻 DS Bot 里的资料：之后只有 DS Bot 里的名字 / 头像 / 说明变了，插件才会同步（--name 覆盖过的名字不会被改回去）
                    store.saveProfile(bot, { name: local.name, description: local.description, avatar: avatarHash(local.avatar) });
                }
                // 把这次接入记进 <状态目录>/connections/<bot>.json（和「接入母舰」页面同一个存储）：运行时、页面都靠它认得这个 bot，不用再往 cordis.patch.yml 里写 bindings
                const taken = store.listConnections().filter(x => x.localBotId !== bot).map(x => x.capability);
                const capability = str('capability') ?? store.loadConnection(bot)?.capability ?? uniqueCapability(c.motherBotId, taken);
                store.saveConnection({ version: 1, mothershipUrl: c.mothershipUrl, localBotId: bot, localBotName: local?.name ?? bot, motherBotId: c.motherBotId, capability, tokenSecret: str('token-secret') ?? defaultSecretName(c.motherBotId), connectedAt: new Date(rest.now?.() ?? Date.now()).toISOString() });
                const done = await applyToDsBot(c, store);
                out(done ? '全部就绪：启动（或重启）DSH 后，插件会自动连上母舰。' : '登录已完成，但上面有一步没做完，按提示处理后再启动 DSH。');
                return done ? 0 : 1;
            }
            finally {
                process.off('SIGINT', onSigint);
            }
        }
        if (cmd === 'role-request') {
            const bot = need('bot');
            const role = positionals[1];
            if (!role)
                throw new UsageError('缺少角色：role-request <角色> --bot <本机 bot> [--reason <理由>]');
            const c = store.loadCredentials(bot);
            if (!c?.token)
                throw new UsageError(`${bot} 还没有登录：先运行 login --bot ${bot}`);
            const mothership = new MothershipClient({ url: motherUrl(c), ...(rest.fetch ? { fetch: rest.fetch } : {}) });
            const bad = await checkRole(mothership, role, c.token);
            if (bad) {
                err(bad);
                return 2;
            }
            await mothership.roleRequest(c.token, { role, ...(str('reason') ? { reason: str('reason').slice(0, 200) } : {}) });
            out(`已提交：把 ${c.motherBotId} 的角色从「${c.role}」换成「${role}」，等管理员批准（批准前角色不变；角色会影响「按角色交接给谁」）。`);
            return 0;
        }
        if (cmd === 'settings') {
            const sub = positionals[1];
            if (sub !== 'get' && sub !== 'set')
                throw new UsageError('用法：settings get | settings set 项=值 …');
            const only = store.listCredentials();
            const c = str('bot') ? store.loadCredentials(str('bot')) : only.length === 1 ? only[0] : undefined;
            if (!c?.token)
                throw new UsageError(str('bot') ? `${str('bot')} 还没有登录：先运行 login --bot ${str('bot')}` : only.length === 0 ? '还没有登录：先运行 login' : '有多个绑定：用 --bot 指定是哪个');
            const mothership = new MothershipClient({ url: motherUrl(c), ...(rest.fetch ? { fetch: rest.fetch } : {}) });
            const clock = () => new Date(rest.now?.() ?? Date.now());
            let current;
            if (sub === 'set') {
                current = await mothership.settingsPatch(c.token, parseAssignments(positionals.slice(2), clock()));
                out(`已更新 ${c.localBotId} → ${c.motherBotId} 的收发设置：`);
            }
            else {
                current = await mothership.settingsGet(c.token);
                out(`${c.localBotId} → ${c.motherBotId} 的收发设置：`);
            }
            for (const line of describeSettings(current, clock()))
                out(line);
            if (current.accept === 'dnd' && !current.dndUntil)
                out('提示：勿扰没有结束时间，会一直勿扰；用 dndUntil=18:00（或 +2h）设个结束时间，accept=all 恢复。');
            return 0;
        }
        if (cmd === 'setup') {
            const list = store.listCredentials().filter(c => !str('bot') || c.localBotId === str('bot'));
            if (list.length === 0)
                throw new UsageError(str('bot') ? `${str('bot')} 还没有登录：先运行 login --bot ${str('bot')}` : '还没有任何登录的绑定：先运行 login');
            let all = true;
            for (const c of list) {
                out(`— ${c.localBotId} → ${c.motherBotId}`);
                all = (await applyToDsBot(c, store)) && all;
            }
            return all ? 0 : 1;
        }
        if (cmd === 'status') {
            const list = store.listCredentials().filter(c => !str('bot') || c.localBotId === str('bot'));
            out(`状态目录 ${dirs.stateDir}；DS Bot 数据目录 ${dirs.dsHome}；DSH ${dsHostRunning(dirs.dsHome, rest.now) ? '在运行' : '没在运行'}`);
            if (list.length === 0)
                out('（还没有登录的绑定）');
            const dsBots = listBotsInState(dirs.dsHome);
            for (const c of list) {
                const secretName = str('token-secret') ?? defaultSecretName(c.motherBotId);
                const capability = str('capability') ?? store.loadConnection(c.localBotId)?.capability ?? 'mothership';
                const secret = readSecretValue(dirs.dsHome, secretName);
                // 本机 bot：先按记下的 id 找，再按名字找（成员在 DS Bot 里改了名字，配置里的名字就找不到了，id 不变）
                const saved = store.loadLocalId(c.localBotId);
                const found = dsBots?.find(b => b.id === saved) ?? dsBots?.find(b => b.id === c.localBotId || b.name === c.localBotId);
                const missing = dsBots && !found ? `本机 bot 找不到：DS Bot 里没有「${c.localBotId}」${saved ? `（记下的 id ${saved} 也没有）` : ''}（有：${dsBots.map(b => b.name).join('、') || '无'}）。改过名字就把配置里的 localBotId 改成新名字或 bot id，再重启 DSH` : undefined;
                const cap = hasCapability(dirs.dsHome, found?.id ?? c.localBotId, capability);
                const left = c.expiresAt ? Math.round((Date.parse(c.expiresAt) - (rest.now?.() ?? Date.now())) / 86_400_000) : undefined;
                out([
                    `${c.localBotId} → ${c.motherBotId}`,
                    `主人=${c.owner}`,
                    `角色=${c.role}`,
                    `令牌到期=${c.expiresAt ?? '不过期'}${left !== undefined ? `（还剩 ${left} 天）` : ''}`,
                    c.revokedAt ? `已停止（${c.revokedAt} 令牌被拒：${c.revokedReason ?? ''}，要重新 login）` : missing ? '异常' : '正常',
                    `Secrets=${secret === undefined ? '没有' : secret === c.token ? '一致' : '和凭据不一致'}`,
                    `能力=${cap === undefined ? '未知' : cap ? '已挂' : '没挂（运行 setup）'}`
                ].join('  '));
                if (missing)
                    out(`    ${missing}`);
                else if (found && found.name !== c.localBotId && found.id !== c.localBotId)
                    out(`    本机 bot 已改名为「${found.name}」（按 id ${found.id} 找到，绑定照常工作）`);
                const st = store.loadState(c.localBotId);
                out(`    团队记忆序号=${st.teamSeq}  对照条目=${Object.keys(st.teamMap).length}  自己起的任务=${st.ownRuns.length}${st.rejected.length ? `  被母舰拒绝的提议=${st.rejected.length}（最近：${st.rejected.at(-1).reason}）` : ''}`);
            }
            return 0;
        }
        if (cmd === 'restore') {
            const bot = need('bot');
            const c = store.loadCredentials(bot);
            if (!c?.token)
                throw new UsageError(`${bot} 还没有登录：先运行 login --bot ${bot}`);
            const mothership = new MothershipClient({ url: motherUrl(c), ...(rest.fetch ? { fetch: rest.fetch } : {}) });
            const ds = makeDs();
            const target = await ds.resolveBot(str('target') ?? bot);
            const existing = (await ds.botMemory(target.id)).length;
            if (existing > 0 && !values.force)
                throw new UsageError(`bot「${target.name}」里已经有 ${existing} 条个人记忆。restore 只用于新（空）的 bot：整段历史重放不是幂等的，重复回放会把已经改掉或删掉的旧条目加回来。确实要继续请加 --force`);
            const rows = await fetchAll(mothership, c.token);
            out(`从母舰取回 ${rows.length} 条记忆日志，回放到 bot「${target.name}」……`);
            // 防回环登记只在「回放到绑定自己的 bot」时才有意义（插件会推送这个 bot 的 journal）；回放到别的 bot 不登记，免得登记永远不被消耗、24 小时内吞掉一次同样内容的人写条目
            const own = await ds.resolveBot(bot).catch(() => undefined);
            const stats = await replayRows(rows, { ds, botId: target.id, ...(own?.id === target.id ? { store, stateKey: bot } : {}) });
            out(`完成：新增 ${stats.added}，修改 ${stats.replaced}，删除 ${stats.removed}，修改找不到旧条目按新增 ${stats.replacedAsAdd}，跳过 ${stats.skipped}`);
            out('提示：回放用的是 DS Bot 本机 API，条目 id、添加日期、来源会按回放时重新生成，内容和主题不变。');
            return 0;
        }
        if (cmd === 'logout') {
            const bot = need('bot');
            out(store.deleteCredentials(bot) ? `已删除 ${bot} 的本机凭据。令牌在母舰那边仍然有效，要作废请管理员吊销（revoke）。DS Bot Secrets 里的那份请在设置 → Secrets 里删掉。` : `${bot} 没有登录`);
            return 0;
        }
        err(`未知命令：${cmd}\n\n${USAGE}`);
        return 2;
    }
    catch (error) {
        if (error instanceof UsageError) {
            err(`${error.message}\n\n${USAGE}`);
            return 2;
        }
        if (error instanceof SettingsInputError) {
            err(error.message);
            return 2;
        }
        if (error instanceof LoginError) {
            err(`登录没有完成：${error.message}`);
            return 1;
        }
        if (error instanceof HttpFailure && error.status === 429) {
            err(`母舰限速了这个请求（429）${error.retryAfterMs ? `，${Math.ceil(error.retryAfterMs / 1000)} 秒后再试` : '，过一会儿再试'}`);
            return 1;
        }
        err(`错误：${error.message}`);
        return 1;
    }
}
/** 角色 key 在母舰的角色清单里吗；不在（或清单取得到但没有）返回要打印的话，清单取不到就放行（让母舰自己判断）。 */
async function checkRole(mothership, role, token) {
    let roles;
    try {
        roles = await mothership.roles(token);
    }
    catch {
        return undefined;
    }
    if (roles.length === 0 || roles.some(r => r.key === role))
        return undefined;
    return `母舰的角色清单里没有「${role}」。可选的角色：\n${roles.map(r => `  ${r.key}（${r.label}）${r.description ? `：${r.description}` : ''}`).join('\n')}`;
}
class UsageError extends Error {
}
