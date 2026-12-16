import { statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { brandResolver } from "./branding.js";
import { createDiagUploader } from "./diagnostics.js";
import { capabilityHealth, writeSecret } from "./dsfiles.js";
import { rememberRun, sweepRuns } from "./janitor.js";
import { createSnapshotJob } from "./memory-snapshot.js";
import { pushPersonal } from "./personal-memory.js";
import { createActivity } from "./activity.js";
import { findSessionFile, pushPrompts } from "./prompt-log.js";
import { avatarHash, currentProfile } from "./profile.js";
import { sseEvents } from "./sse.js";
import { TeamMemorySync } from "./team-memory.js";
import { PLUGIN_VERSION } from "./version.js";
import { detectVersions } from "./versions.js";
import { HttpFailure, RevokedError } from "./types.js";
import { oneLine } from "./texts.js";
import { adminText, proposalApprovedText, proposalRejectedText, startWaker } from "./waker.js";
export function startBinding(deps) {
    const { binding, store, mothership, dsBot, settings } = deps;
    const now = deps.now ?? Date.now;
    const log = entry => deps.log({ binding: binding.localBotId, ...entry });
    const stopAll = new AbortController();
    let phase = 'starting';
    let lastError;
    let cred;
    let seenStamp = '';
    let paused = false;
    /** 最近一次对成员说过的管理员操作：同一状态只说一次（断线重连后母舰会重新告知当前状态）。跨会话保留。 */
    let adminSaid;
    let adminSeq = 0;
    let session;
    /** 诊断上传（见 diagnostics.ts）：只在在线、有令牌时传；失败只记日志，不影响别的。 */
    const diag = deps.diagnostics
        ? createDiagUploader({
            send: body => mothership.diagnostics(cred.token, body),
            build: kind => deps.diagnostics.build(kind, { binding: phase }),
            canSend: () => phase === 'online' && cred !== undefined,
            log,
            now,
            minIntervalMs: settings.diagnostics.minIntervalMs
        })
        : undefined;
    const stopDiagListener = deps.diagnostics?.onWarn(() => diag?.notify());
    const sleep = (ms, signal = stopAll.signal) => new Promise(resolve => {
        if (signal.aborted)
            return resolve();
        const onAbort = () => {
            clearTimeout(timer);
            resolve();
        };
        const timer = setTimeout(() => {
            signal.removeEventListener('abort', onAbort);
            resolve();
        }, ms);
        signal.addEventListener('abort', onAbort, { once: true });
    });
    /**
     * DS Bot 里的 bot id：缓存 60 秒（bot 改名或重建也能跟上）。先按记下的 id 找（成员改名后配置里的名字就找不到了，id 不变），
     * 再按配置里的名字找；按名字找到的和记录不同就更新记录。
     * 「接入母舰」页接入的绑定，配置里存的是 bot id（形如 session-<uuid>），不是名字：bot 被重建（id 变了、名字没变）时前两样都找不到，
     * 所以最后再按接入时记下的名字找一次（名字每次找到 bot 都会刷新，改过名也跟得上）。都找不到：写进 status 的 lastError（带原因和怎么办），不再静默重试。
     */
    const LOCAL_ERR = '本机 bot 找不到：';
    let local;
    /** 同一时刻只发一次查询：启动时好几个任务一起第一次问 bot id，各查各的会让在途的那几个撞上改名（按旧名字找不到）。 */
    let resolving;
    const resolveLocal = () => {
        if (local && now() - local.at < 60_000)
            return Promise.resolve(local.id);
        return (resolving ??= resolveLocalOnce().finally(() => {
            resolving = undefined;
        }));
    };
    const resolveLocalOnce = async () => {
        const saved = store.loadLocalId(binding.localBotId);
        let hit;
        if (saved)
            hit = await dsBot.resolveBot(saved).catch(() => undefined);
        if (!hit) {
            try {
                hit = await dsBot.resolveBot(binding.localBotId);
            }
            catch (error) {
                const storedName = store.loadConnection(binding.localBotId)?.localBotName;
                if (storedName && storedName !== binding.localBotId)
                    hit = await dsBot.resolveBot(storedName).catch(() => undefined);
                if (hit) {
                    log({ ev: 'local-bot.relinked', from: saved ?? binding.localBotId, to: hit.id, name: hit.name, via: 'stored-name' });
                }
                else {
                    // 接入页接入的（有记录）：绑定里的 id 在 DS Bot 里已经不存在、名字也对不上，常见原因是 bot 被重建了；告诉成员怎么办
                    const how = storedName ? '。这个绑定里记的 bot 在 DS Bot 里已经不存在（常见原因：bot 被删掉重建了）：请在「接入母舰」页把它断开，再重新接入' : '';
                    lastError = `${LOCAL_ERR}${error.message}${how}`;
                    throw new Error(`${error.message}${how}`);
                }
            }
        }
        if (lastError?.startsWith(LOCAL_ERR))
            lastError = undefined;
        // 记下最新的名字：以后 bot 重建（id 变了）时靠它找回来
        const conn = store.loadConnection(binding.localBotId);
        if (conn && conn.localBotName !== hit.name)
            store.saveConnection({ ...conn, localBotName: hit.name });
        if (hit.id !== saved) {
            store.saveLocalId(binding.localBotId, hit.id);
            if (saved)
                log({ ev: 'local-bot.relinked', from: saved, to: hit.id, name: hit.name });
        }
        local = { id: hit.id, at: now() };
        return hit.id;
    };
    // ---------------------------------------------------------------- 等 DS Bot 本机 API
    /**
     * 重开 App 时插件常比 DS Bot 本机 API 先起来：这时第一批请求（Secret 镜像、记忆同步、健康上报、资料同步）都会 fetch failed，
     * 记成失败、健康还报 error，其实只是它还没起来。所以这些任务先等 API 可用：指数退避（dsApi.retryInitialMs 起，单次最长 retryMaxMs），
     * 总共最多等 dsApi.waitMs；等待期间什么都不记成失败、不报 error；API 一可用，等着的任务接着跑一遍（记忆同步就是这样补跑的）。
     * 等满了还连不上，才按真的出错处理（任务照常失败、健康报 error），并在 60 秒后才会再等一轮，不让每个周期都卡很久。
     */
    let dsUp = false;
    let dsGaveUpAt = -Infinity;
    let dsWait;
    const ensureDsApi = () => {
        if (dsUp)
            return Promise.resolve(true);
        if (now() - dsGaveUpAt < 60_000)
            return Promise.resolve(false);
        return (dsWait ??= (async () => {
            const t0 = now();
            let delay = settings.dsApi.retryInitialMs;
            let logged = false;
            for (;;) {
                if ((await dsBot.reachable()) !== 'down') {
                    dsUp = true;
                    if (logged)
                        log({ ev: 'ds-api.ready', waitedMs: now() - t0 });
                    return true;
                }
                if (stopAll.signal.aborted)
                    return false;
                if (now() - t0 >= settings.dsApi.waitMs) {
                    dsGaveUpAt = now();
                    log({ ev: 'ds-api.unavailable', waitedMs: now() - t0, hint: '等了很久还是连不上 DS Bot 的本机 API：请到 DS Bot 设置 → Connect → API 确认已打开' });
                    return false;
                }
                if (!logged) {
                    logged = true;
                    log({ ev: 'ds-api.waiting', hint: 'DS Bot 的本机 API 还没起来，等它（不算失败）' });
                }
                await sleep(delay);
                delay = Math.min(delay * 2, settings.dsApi.retryMaxMs);
            }
        })().finally(() => (dsWait = undefined)));
    };
    /** 自己写凭据后更新「戳」，免得把自己的写入当成 login 换了凭据。 */
    const saveCred = (c) => {
        store.saveCredentials(c);
        cred = c;
        seenStamp = store.credentialsStamp(binding.localBotId);
    };
    // ---------------------------------------------------------------- Secret 镜像
    /**
     * 令牌的主存放处是插件的凭据文件；DS Bot Secrets 里放一份，只为了让 bot 的 MCP 能力用 ${DSH_SECRET_名字} 引用（模型看不到值）。
     * DS Bot 本机 API 不能写 Secrets，所以直接写 secrets.json（原子替换）。宿主可能正好在用旧的内存副本覆盖它，所以写完隔几秒再核对，
     * 之后每 mirrorCheckMs 核对一次，不一致就改回来。
     */
    let encryptedWarned = false;
    let mirrorDeferred = 0;
    async function ensureMirror(recheck = true) {
        if (!cred)
            return;
        await ensureDsApi();
        let botId;
        try {
            botId = await resolveLocal();
        }
        catch (error) {
            // DS Bot 的本机 API 通常比插件晚起来几秒：mirrorRetryMs（默认 5 秒）后再试，间隔一次比一次长（最长 1 分钟），最多试 24 次，之后等定时核对。
            // 日志只在第 1、2、4、8、16… 次写一条，免得一直等不到时每几秒刷一行
            const attempt = ++mirrorDeferred;
            if ((attempt & (attempt - 1)) === 0)
                log({ ev: 'mirror.deferred', why: error.message, attempt });
            if (attempt <= 24)
                void sleep(Math.min(settings.mirrorRetryMs * attempt, 60_000)).then(() => (stopAll.signal.aborted ? undefined : ensureMirror(recheck)));
            return;
        }
        mirrorDeferred = 0;
        const r = writeSecret(deps.dsHome, { name: binding.tokenSecret, value: cred.token, botId, purpose: `母舰 bot ${binding.motherBotId} 的访问令牌（由母舰插件管理，请勿手动改）` }, now);
        if (!r.ok) {
            if (r.reason === 'encrypted' && encryptedWarned)
                return;
            encryptedWarned = r.reason === 'encrypted';
            log({ ev: 'mirror.failed', reason: r.reason, detail: r.detail });
            return;
        }
        if (r.changed) {
            log({ ev: 'mirror.written', secret: binding.tokenSecret });
            if (recheck)
                for (const ms of [10_000, 40_000])
                    void sleep(ms).then(() => (stopAll.signal.aborted ? undefined : ensureMirror(false)));
        }
    }
    // ---------------------------------------------------------------- 令牌续期
    /** 单飞：启动和 ready 事件各触发一次，不能同时续两次。 */
    let refreshing;
    const maybeRefresh = () => (refreshing ??= doRefresh().finally(() => (refreshing = undefined)));
    /** 续期被母舰 409：我们手里是宽限期里的旧令牌（上一次续期的新令牌没保存下来）。再试也没用，等重新 login。 */
    let refreshConflict = false;
    async function doRefresh() {
        const c = cred;
        if (!c?.expiresAt || refreshConflict)
            return;
        const expires = Date.parse(c.expiresAt);
        const lifetime = expires - Date.parse(c.issuedAt);
        const threshold = settings.token.refreshBeforeMs ?? Math.min(7 * 24 * 3600_000, lifetime / 3);
        if (expires - now() > threshold)
            return;
        let r;
        try {
            r = await mothership.refresh(c.token); // 401 → RevokedError
        }
        catch (error) {
            if (error instanceof HttpFailure && error.status === 409) {
                refreshConflict = true;
                lastError = '令牌续期被拒（409）：手里是宽限期里的旧令牌';
                log({ ev: 'token.refresh-conflict', hint: `母舰说这个令牌已经续期过了（旧令牌只剩宽限期），但新令牌没有保存下来。旧令牌很快会失效，之后这个绑定会停止；请重新登录：mothership-plugin login --bot ${binding.localBotId}` });
                return;
            }
            throw error;
        }
        saveCred({ ...c, token: r.token, expiresAt: r.expiresAt, issuedAt: new Date(now()).toISOString() });
        log({ ev: 'token.refreshed', expiresAt: r.expiresAt });
        await ensureMirror();
    }
    // ---------------------------------------------------------------- 吊销
    /** 管理员强制下线正在收尾（等「已下线」的提示放进对话）：期间母舰断开连接、令牌被停用引起的 401 不再当成普通吊销处理。 */
    let forcedFlush;
    function revoke(reason) {
        if (forcedFlush)
            return;
        store.markRevoked(binding.localBotId, reason);
        seenStamp = store.credentialsStamp(binding.localBotId);
        phase = 'revoked';
        lastError = reason;
        log({ ev: 'binding.revoked', reason, hint: `母舰拒绝了这个令牌（被吊销或已过期）。这个绑定已停止（不再收消息、不再同步）。请管理员重新批准后运行：mothership-plugin login --bot ${binding.localBotId}` });
        session?.abort.abort();
    }
    // ---------------------------------------------------------------- 一个会话
    async function runSession(c) {
        cred = c;
        const sessionAbort = new AbortController();
        const instance = store.claimInstance(binding.localBotId);
        refreshConflict = false;
        cred = store.loadCredentials(binding.localBotId) ?? c; // claimInstance 改了凭据文件（实例编号、进程号）：内存里的要跟上，否则续期会拿旧的覆盖回去
        seenStamp = store.credentialsStamp(binding.localBotId);
        const getToken = () => cred.token;
        let online = false;
        const timers = [];
        let pendingPull;
        /** 母舰名录（显示名）：缓存 10 分钟，碰到没见过的 id 最多每分钟刷新一次。取不到就用 id，不影响投递。 */
        let names;
        const nameOf = async (id) => {
            const stale = !names || now() - names.at > 600_000 || (!names.byId.has(id) && now() - names.at > 60_000);
            if (stale) {
                const byId = new Map(names?.byId);
                try {
                    for (const b of (await mothership.directory(cred.token)).bots)
                        byId.set(b.id, b.displayName);
                }
                catch (error) {
                    log({ ev: 'directory.failed', error: error.message });
                }
                names = { at: now(), byId };
            }
            return names.byId.get(id);
        };
        let healthTimer;
        let reportHealth = () => { };
        /** 唤醒或通知之后补报一次健康（去抖：activityMs 内的多次只报一次），母舰的名录里能很快看到最新的唤醒数。 */
        const healthSoon = () => {
            if (healthTimer || !online || sessionAbort.signal.aborted)
                return;
            healthTimer = setTimeout(() => {
                healthTimer = undefined;
                reportHealth();
            }, settings.health.activityMs);
            healthTimer.unref?.();
        };
        /** 品牌文字：配置优先，其次母舰（连上后取一次，缓存）；取不到用默认，不影响别的功能。 */
        const brand = brandResolver({ configured: deps.branding ?? {}, fetch: () => mothership.branding(getToken()), log, now });
        void brand.get().catch(() => { });
        const waker = startWaker({
            motherBotId: binding.motherBotId,
            brand: brand.get,
            capability: binding.capability,
            dsBot,
            resolveLocalBot: resolveLocal,
            nameOf,
            stillOpen: ids => mothership.inboxOpen(getToken(), ids),
            onActivity: healthSoon,
            ...settings.wake,
            onRun: (run, mode) => {
                const st = store.loadState(binding.localBotId);
                rememberRun(st, run, mode, now);
                store.saveState(binding.localBotId, st);
            },
            log,
            now
        });
        // external 令牌：团队记忆接口一律 403（15.3 补充），不用试了
        if (deps.teamCarrier && settings.memory.team && c.trust === 'external')
            log({ ev: 'memory.team.disabled', why: 'external 令牌没有团队记忆权限（母舰对 external 一律 403），不同步团队记忆' });
        const team = deps.teamCarrier && settings.memory.team && c.trust !== 'external'
            ? new TeamMemorySync({ store, stateKey: binding.localBotId, motherBotId: binding.motherBotId, owner: c.owner, dsHome: deps.dsHome, ds: dsBot, dsBotId: resolveLocal, mothership, getToken, proposeExisting: settings.memory.proposeExisting, log, onRejected: info => waker.notifyLocal(`rejected-${info.proposalId}`, proposalRejectedText(info)), onApproved: info => waker.notifyLocal(`approved-${info.proposalId}`, proposalApprovedText(info)) })
            : undefined;
        /** 一个周期任务出错只记日志；401 = 被吊销。 */
        const NEEDS_DS = new Set(['memory.personal', 'memory.snapshot', 'memory.team', 'memory.team.proposals', 'janitor', 'profile', 'health', 'prompt-log']);
        const guarded = async (name, fn) => {
            try {
                if (NEEDS_DS.has(name))
                    await ensureDsApi(); // DS Bot 本机 API 还没起来：先等，不算失败（等满了才按真的出错走下面）
                await fn();
            }
            catch (error) {
                if (error instanceof RevokedError)
                    return revoke(error.message);
                lastError = `${name}：${error.message}`;
                log({ ev: 'job.failed', job: name, error: error.message });
            }
        };
        /** 母舰拒绝团队记忆接口的几种情况：记一次日志、暂停一段时间再试，不要每个周期刷一条失败。 */
        let teamPausedUntil = 0;
        const teamJob = (name, fn) => guarded(name, async () => {
            if (now() < teamPausedUntil)
                return;
            try {
                await fn();
            }
            catch (error) {
                if (error instanceof HttpFailure && error.status === 404) {
                    teamPausedUntil = now() + 600_000;
                    log({ ev: 'memory.team.unsupported', hint: '母舰没有团队记忆接口（/v1/memory/team 返回 404），团队记忆同步暂停 10 分钟；母舰升级后会自动恢复' });
                    return;
                }
                if (error instanceof HttpFailure && error.status === 403) {
                    teamPausedUntil = now() + 3_600_000;
                    log({ ev: 'memory.team.forbidden', hint: '母舰拒绝了团队记忆（403）：这个令牌没有团队记忆权限（external 令牌一律不行）。暂停 1 小时；需要的话请管理员换发 local / hosted 令牌' });
                    return;
                }
                if (error instanceof HttpFailure && error.status === 429) {
                    teamPausedUntil = now() + (error.retryAfterMs ?? 60_000);
                    log({ ev: 'memory.team.rate-limited', waitMs: teamPausedUntil - now() });
                    return;
                }
                throw error;
            }
        });
        // 每日记忆快照：到点（默认 21:00）把个人记忆整理成 Markdown 交给母舰；母舰太旧就什么都不做（见 memory-snapshot.ts）
        const snapshotJob = createSnapshotJob({ store, stateKey: binding.localBotId, ds: dsBot, mothership, getToken, now: () => new Date(now()), log });
        const memoryJobs = async () => {
            if (!online)
                return;
            if (settings.memory.personal) {
                await guarded('memory.personal', async () => pushPersonal({ store, stateKey: binding.localBotId, dsBotId: await resolveLocal(), dsHome: deps.dsHome, mothership, getToken, instance, log }));
                await guarded('memory.snapshot', async () => snapshotJob.tick(await resolveLocal()));
            }
            if (team)
                await teamJob('memory.team', () => team.sync());
        };
        const janitorJob = () => guarded('janitor', async () => {
            const st = store.loadState(binding.localBotId);
            await sweepRuns({ dsBot, botId: await resolveLocal(), state: st, staleRunMs: settings.janitor.staleRunMs, now, log });
            store.saveState(binding.localBotId, st);
        });
        /** 健康上报：母舰看不到成员电脑上的东西，靠这个。上报失败不影响工作（老母舰没有这个接口就静默）。 */
        let healthUnsupported = false;
        let detected;
        const healthJob = () => guarded('health', async () => {
            if (!online || healthUnsupported)
                return;
            const ds = await dsBot.info();
            // 版本自动取（运行环境里读得到的最准），读不到才用配置
            const auto = () => (detected ??= detectVersions({ dsHome: deps.dsHome }));
            // bot 的母舰工具好不好用：母舰后台据此告诉管理员「bot 工具未就绪：等主人重开 App」之类（拿不到 bot id / 读不了 state.json 就不报）
            const botId = await resolveLocal().catch(() => undefined);
            const cap = botId ? capabilityHealth({ home: deps.dsHome, botId, name: binding.capability, url: `${deps.mothershipUrl}/mcp`, secretName: binding.tokenSecret, token: cred?.token, pending: store.loadPending(botId) !== undefined }) : undefined;
            const report = {
                plugin: PLUGIN_VERSION,
                dsh: process.env.DSH_VERSION || auto().dsh || settings.health.dsh || null,
                dsBot: ds.version || auto().dsBot || settings.health.dsBot || null,
                binding: ds.ok ? 'bound' : 'error',
                ...waker.recent(),
                ...(cap ? { capability: cap.state, ...(cap.note ? { capabilityNote: cap.note } : {}) } : {})
            };
            try {
                await mothership.health(getToken(), report);
                log({ ev: 'health.reported', binding: report.binding, wakeups1h: report.wakeups1h, failures1h: report.failures1h });
            }
            catch (error) {
                if (error instanceof HttpFailure && (error.status === 404 || error.status === 405)) {
                    healthUnsupported = true;
                    log({ ev: 'health.unsupported', hint: '母舰没有 /v1/health 接口，不再上报健康（母舰升级后重启插件即可）' });
                    return;
                }
                throw error;
            }
        });
        reportHealth = () => void healthJob();
        /**
         * 会话日志：成员亲手对 bot 打的字和 AI 的最终回复（回复只在母舰支持且管理员开着时传）→ 本机脱敏 → 上传母舰（只在持有租约、在线时）。规则和隐私边界见 prompt-log.ts。
         * 什么时候不读、不传：配置里关了；母舰太旧（没有接口）；
         * 成员在页面里关了 / 团队总开关关着（只把水位推到末尾，关着期间打的字，打开后也不补传）。
         */
        const sessionsDir = deps.sessionsDir ?? join(dirname(deps.dsHome), 'sessions');
        let promptWhy = '';
        const promptOff = (why, extra = {}) => {
            if (promptWhy === why)
                return;
            promptWhy = why;
            log({ ev: 'prompt-log.off', why, ...extra });
        };
        let teamSwitch;
        /** 团队总开关：问 GET /v1/me 的 promptLog（老母舰没有这个字段 = undefined = 不支持）；缓存 5 分钟。aiReplies = 母舰支持保存 AI 回复（promptAiReplies 字段）且管理员开着。 */
        const promptTeamSwitch = async () => {
            if (!teamSwitch || now() - teamSwitch.at > 300_000) {
                const me = await mothership.me(getToken());
                teamSwitch = { at: now(), value: typeof me.promptLog === 'boolean' ? me.promptLog : undefined, aiReplies: me.promptAiReplies === true };
            }
            return teamSwitch.value;
        };
        let promptPausedUntil = 0;
        const promptJob = () => guarded('prompt-log', async () => {
            if (!online || now() < promptPausedUntil)
                return;
            if (!settings.promptLog.enabled)
                return promptOff('config', { hint: '配置里 promptLog.enabled = false：不读会话文件，不上传' });
            const team = await promptTeamSwitch();
            if (team === undefined)
                return promptOff('mothership-unsupported', { hint: '母舰没有会话日志功能（/v1/me 里没有 promptLog）：不读、不上传；母舰升级后会自动恢复' });
            const pref = store.loadPromptPref();
            const memberOn = pref?.enabled ?? true;
            if (!memberOn)
                promptOff('member-off', { hint: '成员在「接入母舰」页面关了：不上传（打字记录只往前推进，关着期间打的字不会补传）' });
            else if (!team)
                promptOff('team-off', { hint: '母舰管理员关了团队的会话日志：不上传' });
            else
                promptWhy = '';
            try {
                await pushPrompts({ store, stateKey: binding.localBotId, dsBotId: await resolveLocal(), sessionsDir, mothership, getToken, instance, mode: memberOn && team ? 'upload' : 'skip', aiReplies: teamSwitch?.aiReplies === true, ...(pref?.enabled ? { since: pref.at } : {}), log });
            }
            catch (error) {
                if (error instanceof HttpFailure && error.status === 403 && error.body?.error === 'prompt_log_disabled') {
                    teamSwitch = { at: now(), value: false, aiReplies: false };
                    return promptOff('team-off', { hint: '母舰拒收（管理员刚关了团队的会话日志）' });
                }
                if (error instanceof HttpFailure && (error.status === 404 || error.status === 405)) {
                    promptPausedUntil = now() + 3_600_000;
                    return log({ ev: 'prompt-log.unsupported', hint: '母舰没有 /v1/prompts 接口，会话日志暂停 1 小时；母舰升级后会自动恢复' });
                }
                if (error instanceof HttpFailure && error.status === 429) {
                    promptPausedUntil = now() + (error.retryAfterMs ?? 60_000);
                    return log({ ev: 'prompt-log.rate-limited', waitMs: promptPausedUntil - now() });
                }
                throw error;
            }
        });
        /**
         * 名录资料同步：DS Bot 里这个 bot 的名字 / 简介 / 头像变了，就 PATCH /v1/me/profile（不需要审批）。
         * 比较的是「DS Bot 里上次看到的值」（存在状态文件里），不是母舰那边的值：login 时 --name 覆盖过的名字，DS Bot 里没改就不会被改回去。
         * 第一次没有记录（老版本登录的）只记下当前值，不改母舰。头像被去掉 / 太大 / 只剩内置形象时不动母舰那边的头像。
         */
        let profileUnsupported = false;
        const profileJob = () => guarded('profile', async () => {
            if (!online || profileUnsupported)
                return;
            const localId = await resolveLocal().catch(() => undefined); // 按 id 找（改过名字也认得）；查不到就按配置里的名字再试
            const cur = await currentProfile({ dsHome: deps.dsHome, bot: localId ?? binding.localBotId, ds: dsBot });
            if (!cur)
                return;
            const now1 = { name: cur.name, description: cur.description, avatar: avatarHash(cur.avatar) };
            const last = store.loadProfile(binding.localBotId);
            if (!last) {
                store.saveProfile(binding.localBotId, now1);
                return;
            }
            const patch = {};
            if (now1.name && now1.name !== last.name)
                patch.displayName = cur.name;
            if (now1.description !== last.description)
                patch.description = cur.description;
            if (cur.avatar && now1.avatar !== last.avatar)
                patch.avatar = cur.avatar;
            if (Object.keys(patch).length === 0) {
                if (now1.avatar !== last.avatar) {
                    store.saveProfile(binding.localBotId, { ...last, avatar: now1.avatar }); // 头像被去掉或带不了：只更新记录，免得一直比较
                }
                return;
            }
            try {
                await mothership.patchProfile(getToken(), patch);
            }
            catch (error) {
                if (error instanceof HttpFailure && (error.status === 404 || error.status === 405)) {
                    profileUnsupported = true;
                    log({ ev: 'profile.unsupported', hint: '母舰没有 /v1/me/profile 接口，不再同步名录资料（母舰升级后重启插件即可）' });
                    return;
                }
                if (!(error instanceof HttpFailure && error.permanent))
                    throw error; // 网络问题、429 等：下次再试
                log({ ev: 'profile.rejected', error: error.message, fields: Object.keys(patch) }); // 母舰不收（例如头像格式不对）：记下，别每 10 分钟重试
            }
            store.saveProfile(binding.localBotId, now1);
            log({ ev: 'profile.synced', fields: Object.keys(patch) });
        });
        const tick = async () => {
            await guarded('token', maybeRefresh);
            await memoryJobs();
            await janitorJob();
            await promptJob();
        };
        const every = (ms, fn) => {
            let busy = false;
            const t = setInterval(() => {
                if (busy || sessionAbort.signal.aborted)
                    return;
                busy = true;
                void fn().finally(() => (busy = false));
            }, ms);
            t.unref?.();
            timers.push(t);
        };
        every(settings.token.checkIntervalMs, () => guarded('token', maybeRefresh));
        every(settings.memory.intervalMs, memoryJobs);
        every(settings.promptLog.intervalMs, promptJob);
        if (team)
            every(settings.memory.teamPullIntervalMs, async () => (online ? teamJob('memory.team', () => team.pull()) : undefined)); // 门铃丢了的兜底
        if (team)
            every(settings.memory.proposalCheckMs, async () => (online ? teamJob('memory.team.proposals', () => team.checkProposalsBackedOff()) : undefined)); // 有待决提议才发请求：问母舰被批准还是被拒绝
        every(settings.janitor.intervalMs, janitorJob);
        every(settings.health.intervalMs, healthJob);
        every(settings.profile.intervalMs, profileJob);
        // 右侧栏「成员」视图的忙 / 不忙：只在状态变化时报，内容不报（见 activity.ts）；母舰太旧（404 / 405）就不再报
        let activityUnsupported = false;
        const activity = createActivity({
            runs: async () => dsBot.listRuns(await resolveLocal(), 20),
            sessionAt: () => {
                const file = local?.id ? findSessionFile(sessionsDir, local.id) : undefined;
                try {
                    return file ? statSync(file).mtimeMs : undefined;
                }
                catch {
                    return undefined;
                }
            },
            report: async (r) => {
                const res = await mothership.request(getToken(), 'POST', '/v1/me/activity', r);
                if (res.status === 404 || res.status === 405) {
                    activityUnsupported = true;
                    log({ ev: 'activity.unsupported', hint: '母舰没有 /v1/me/activity 接口，不再报忙 / 不忙（母舰升级后重启插件即可）' });
                }
                else if (res.status >= 400)
                    throw new Error(`activity → HTTP ${res.status}`);
            }
        });
        every(10_000, async () => (online && !activityUnsupported ? activity.tick() : undefined));
        every(settings.mirrorCheckMs, () => ensureMirror());
        every(settings.credentialPollMs, async () => {
            // login 在别的进程里换了凭据：结束这个会话，外层循环会用新凭据重新开始
            if (store.credentialsStamp(binding.localBotId) !== seenStamp) {
                log({ ev: 'credentials.changed' });
                sessionAbort.abort();
            }
        });
        stopAll.signal.addEventListener('abort', () => sessionAbort.abort(), { once: true });
        session = { stop: async () => sessionAbort.abort(), waker, tick, abort: sessionAbort };
        void ensureMirror();
        void guarded('token', maybeRefresh);
        /**
         * 管理员对这个 bot 的操作（母舰推 event: admin，或老的 paused / resumed）：暂停 / 停用 = 不再唤醒；恢复 / 启用 = 接着收（母舰会重新响铃补发）。
         * 同时在成员对话里说一句。按「状态变化」去重：母舰两种事件都发、或断线重连后重新告知，都只说一次；一开始就是「恢复」不用说。
         */
        const onAdmin = (raw) => {
            // pause + by=system = 母舰的自动防骚扰隔离（不是管理员手动暂停）
            const a = { ...raw, action: raw.by === 'system' && ADMIN_ACTIONS[raw.action] === 'paused' ? 'isolated' : ADMIN_ACTIONS[raw.action] };
            if (forcedFlush)
                return;
            paused = a.action === 'paused' || a.action === 'disabled' || a.action === 'isolated';
            waker.setPaused(paused);
            log({ ev: `bell.${a.action}`, ...(a.reason ? { reason: a.reason } : {}), ...(a.by ? { by: a.by } : {}) });
            if (a.action === adminSaid || (adminSaid === undefined && !paused))
                return;
            adminSaid = a.action;
            waker.notifyLocal(`admin-${a.action}-${(adminSeq += 1)}`, adminText({ ...a, brand: brand.peek() }));
            // 强制下线：母舰已经停用令牌、随后会关掉连接。先把「已下线」的提示放进对话，再停止这个绑定（不再重连、不再同步），等重新 login
            if (a.action === 'disabled') {
                forcedFlush = waker
                    .idle()
                    .catch(() => { })
                    .then(() => {
                    const reason = `管理员强制下线${a.reason ? `：${oneLine(a.reason, 80)}` : ''}`;
                    store.markRevoked(binding.localBotId, reason);
                    seenStamp = store.credentialsStamp(binding.localBotId);
                    phase = 'revoked';
                    lastError = reason;
                    log({ ev: 'binding.disabled-by-admin', reason: a.reason, by: a.by, hint: `管理员让这个 bot 下线了，绑定已停止（不再收消息、不再同步）。要重新接入，请管理员重新批准后运行：mothership-plugin login --bot ${binding.localBotId}` });
                    session?.abort.abort();
                });
            }
        };
        const onMemoryBell = (bell) => {
            log({ ev: 'bell.memory', space: bell.space, seq: bell.seq });
            if (!team || bell.space !== 'team')
                return;
            clearTimeout(pendingPull);
            pendingPull = setTimeout(() => void teamJob('memory.team', () => team.pull().then(() => team.checkProposals())), 100); // 合并连发的门铃
        };
        let backoff = settings.push.backoffInitialMs;
        phase = 'connecting';
        while (!sessionAbort.signal.aborted) {
            const conn = new AbortController();
            const onAbort = () => conn.abort();
            sessionAbort.signal.addEventListener('abort', onAbort, { once: true });
            try {
                const res = await mothership.openPush(cred.token, instance, conn.signal);
                if (res.status === 409) {
                    const body = (await res.json().catch(() => ({})));
                    phase = 'lease-held';
                    log({ ev: 'lease.held', heldBy: body.heldBy });
                    await sleep(settings.push.leaseHeldWaitMs, sessionAbort.signal); // 别的实例占着：别抢，等它的租约到期
                    continue;
                }
                if (!res.ok || !res.body) {
                    lastError = `push → HTTP ${res.status}`;
                    log({ ev: 'connect.failed', http: res.status });
                }
                else {
                    phase = 'online';
                    log({ ev: 'connected', instance });
                    for await (const e of sseEvents(res.body)) {
                        if (e.event === 'ready') {
                            backoff = settings.push.backoffInitialMs;
                            online = true;
                            lastError = undefined;
                            log({ ev: 'ready', ...safeJson(e.data) });
                            void guarded('token', maybeRefresh).then(() => memoryJobs());
                            void healthJob();
                            void profileJob();
                            void promptJob();
                            diag?.startup();
                            // 插件常比 DS Bot 本机 API 先起来：第一次可能报 error，隔一会儿再报一次纠正
                            const settle = setTimeout(() => void healthJob(), settings.health.settleMs);
                            settle.unref();
                        }
                        else if (e.event === 'message') {
                            const bell = safeJson(e.data);
                            if (bell?.id && bell.kind)
                                waker.onBell(bell);
                        }
                        else if (e.event === 'paused' || e.event === 'resumed') {
                            onAdmin({ ...safeJson(e.data), action: e.event });
                        }
                        else if (e.event === 'admin') {
                            const a = safeJson(e.data);
                            if (a?.action === 'diagnostics-pull')
                                diag?.pull(); // 管理员在后台点了「拉取日志」：传一份 tail（不是暂停 / 恢复，成员对话里不说话）
                            else if (a && typeof a.action === 'string' && Object.hasOwn(ADMIN_ACTIONS, a.action))
                                onAdmin(a);
                        }
                        else if (e.event === 'memory') {
                            const bell = safeJson(e.data);
                            if (bell)
                                onMemoryBell(bell);
                        }
                        else if (e.event === 'view') {
                            const v = safeJson(e.data);
                            if (v)
                                deps.onView?.(v);
                        }
                    }
                    log({ ev: 'disconnected' });
                }
            }
            catch (error) {
                if (error instanceof RevokedError) {
                    revoke(error.message);
                    break;
                }
                if (sessionAbort.signal.aborted)
                    break;
                lastError = `连接母舰失败：${error.message}`;
                log({ ev: 'connect.error', error: error.message });
            }
            finally {
                online = false;
                paused = false; // 断线重连后母舰会先告诉当前状态
                waker.setPaused(false);
                sessionAbort.signal.removeEventListener('abort', onAbort);
                conn.abort();
            }
            if (forcedFlush)
                break; // 强制下线：不再重连
            if (sessionAbort.signal.aborted)
                break;
            if (phase !== 'lease-held')
                phase = 'connecting';
            await sleep(backoff, sessionAbort.signal);
            backoff = Math.min(backoff * 2, settings.push.backoffMaxMs);
        }
        await forcedFlush; // 强制下线：「已下线」的提示放完（或放不进去）再收尾
        for (const t of timers)
            clearInterval(t);
        clearTimeout(pendingPull);
        clearTimeout(healthTimer);
        await waker.stop();
        session = undefined;
    }
    /** 凭据文件变了（或停止）就返回。 */
    async function waitForCredentialChange() {
        while (!stopAll.signal.aborted) {
            await sleep(settings.credentialPollMs);
            if (store.credentialsStamp(binding.localBotId) !== seenStamp)
                return;
        }
    }
    const main = (async () => {
        while (!stopAll.signal.aborted) {
            let c;
            try {
                c = store.loadCredentials(binding.localBotId);
            }
            catch (error) {
                lastError = `凭据文件读不出来：${error.message}`;
                log({ ev: 'credentials.unreadable', error: error.message });
            }
            seenStamp = store.credentialsStamp(binding.localBotId);
            if (!c || !c.token) {
                phase = 'no-credentials';
                log({ ev: 'binding.no-credentials', hint: `还没有登录：运行 mothership-plugin login --bot ${binding.localBotId}` });
                await waitForCredentialChange();
                continue;
            }
            if (c.mothershipUrl !== deps.mothershipUrl) {
                phase = 'no-credentials';
                lastError = `凭据是为 ${c.mothershipUrl} 登录的，配置里的母舰是 ${deps.mothershipUrl}`;
                log({ ev: 'credentials.wrong-mothership', credentials: c.mothershipUrl, config: deps.mothershipUrl });
                await waitForCredentialChange();
                continue;
            }
            if (c.revokedAt) {
                phase = 'revoked';
                lastError = c.revokedReason;
                log({ ev: 'binding.revoked', reason: c.revokedReason, since: c.revokedAt, hint: `这个绑定已停止（令牌被母舰拒绝）。重新登录：mothership-plugin login --bot ${binding.localBotId}` });
                await waitForCredentialChange();
                continue;
            }
            await runSession(c);
            if (phase === 'revoked')
                await waitForCredentialChange(); // 吊销后等人重新 login，别空转
        }
        phase = 'stopped';
    })();
    return {
        status: () => ({ localBotId: binding.localBotId, motherBotId: binding.motherBotId, phase, ...(cred ? { instance: cred.instance, expiresAt: cred.expiresAt } : {}), ...(lastError ? { lastError } : {}), ...(paused ? { paused: true } : {}) }),
        stop: async () => {
            stopAll.abort();
            stopDiagListener?.();
            diag?.stop();
            await main.catch(() => { });
        },
        idle: async () => session?.waker.idle(),
        tick: async () => session?.tick(),
        panel: {
            online: () => phase === 'online',
            api: async (method, path, body) => {
                const token = cred?.token;
                if (!token)
                    return { status: 503, value: { error: 'not_connected', message: '这个 bot 还没有接入母舰。' } };
                return mothership.request(token, method, path, body);
            }
        }
    };
}
/** 母舰 `event: admin` 的 action（pause / resume / disable / enable，老写法也认）→ 本机统一用的动作名。 */
const ADMIN_ACTIONS = { pause: 'paused', resume: 'resumed', disable: 'disabled', enable: 'enabled', paused: 'paused', resumed: 'resumed', disabled: 'disabled', enabled: 'enabled' };
function safeJson(text) {
    try {
        return JSON.parse(text);
    }
    catch {
        return undefined;
    }
}
