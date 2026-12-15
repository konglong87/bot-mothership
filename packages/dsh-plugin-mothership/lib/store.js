import { createHash, randomBytes } from 'node:crypto';
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
/**
 * 插件自己的状态目录（默认 <DSH_HOME>/mothership，权限 0700，文件 0600）：
 *   bindings/<bot>.json   登录凭据（令牌的主存放处；DS Bot Secrets 里放一份给 bot 的 MCP 能力用，见 secrets.ts）
 *   state/<bot>.json      同步游标、团队记忆的「母舰 key ↔ 本机条目」对照、自己起的任务编号
 *   state/<bot>.echo      防回环登记簿（追加写，+ 登记 / - 消耗）
 * 所有写入都是「临时文件 + rename」，崩溃时不会留下半个文件。
 */
/** 文件名：非 ASCII（中文 bot 名）按码点转成 ~xxxx，不同的名字不会撞成同一个文件。 */
export const keyOf = (localBotId) => localBotId.replace(/[^A-Za-z0-9._-]/gu, c => `~${c.codePointAt(0).toString(16)}`).slice(0, 120) || '_';
const emptyState = () => ({ version: 1, personalCursors: {}, teamSeq: 0, teamMap: {}, teamProposals: {}, ownRuns: [], rejected: [] });
/** 防回环指纹：范围 + 操作 + 正文（不含主题：同一段正文在 API 写入和 journal 里的主题名不一定一样）。 */
export const fingerprint = (scope, op, text) => createHash('sha256').update(`${scope}\0${op}\0${text.trim()}`).digest('hex').slice(0, 24);
const ECHO_TTL_MS = 24 * 3600_000;
const ECHO_COMPACT_LINES = 2000;
function writeAtomic(path, content) {
    const temp = `${path}.${process.pid}.${randomBytes(3).toString('hex')}.tmp`;
    writeFileSync(temp, content, { mode: 0o600 });
    chmodSync(temp, 0o600);
    renameSync(temp, path);
}
function rm(path) {
    try {
        unlinkSync(path);
    }
    catch {
        /* 本来就没有 */
    }
}
function readJson(path) {
    try {
        return JSON.parse(readFileSync(path, 'utf8'));
    }
    catch (error) {
        if (error.code === 'ENOENT')
            return undefined;
        throw error;
    }
}
export function pidAlive(pid) {
    if (!Number.isInteger(pid) || pid <= 0)
        return false; // 0 和负数在 kill 里表示进程组，不能当成一个进程
    try {
        process.kill(pid, 0);
        return true;
    }
    catch (error) {
        return error.code === 'EPERM';
    }
}
export const newInstance = () => `${hostname().replace(/[^A-Za-z0-9._-]/g, '').slice(0, 30) || 'host'}-${randomBytes(4).toString('hex')}`;
export class PluginStore {
    dir;
    now;
    constructor(dir, now = () => new Date()) {
        this.dir = dir;
        this.now = now;
        for (const sub of ['bindings', 'state', 'connections', 'pending-capabilities', 'pending-disconnects'])
            mkdirSync(join(dir, sub), { recursive: true, mode: 0o700 });
        try {
            chmodSync(dir, 0o700);
        }
        catch {
            /* 不是自己建的目录 */
        }
    }
    bindingPath = (localBotId) => join(this.dir, 'bindings', `${keyOf(localBotId)}.json`);
    statePath = (localBotId) => join(this.dir, 'state', `${keyOf(localBotId)}.json`);
    localIdPath = (localBotId) => join(this.dir, 'state', `${keyOf(localBotId)}.local.json`);
    profilePath = (localBotId) => join(this.dir, 'state', `${keyOf(localBotId)}.profile.json`);
    promptCursorPath = (localBotId) => join(this.dir, 'state', `${keyOf(localBotId)}.prompts.json`);
    promptPrefPath = () => join(this.dir, 'prompt-log.json');
    sessionMcpPrefPath = () => join(this.dir, 'session-mcp.json');
    snapshotPath = (localBotId) => join(this.dir, 'state', `${keyOf(localBotId)}.snapshot.json`);
    autoJoinPath = () => join(this.dir, 'auto-join.json');
    echoPath = (localBotId) => join(this.dir, 'state', `${keyOf(localBotId)}.echo`);
    // ---- 凭据 ----
    loadCredentials(localBotId) {
        return readJson(this.bindingPath(localBotId));
    }
    saveCredentials(c) {
        writeAtomic(this.bindingPath(c.localBotId), `${JSON.stringify(c, null, 2)}\n`);
    }
    deleteCredentials(localBotId) {
        const path = this.bindingPath(localBotId);
        if (!existsSync(path))
            return false;
        unlinkSync(path); // 令牌在母舰那边仍然有效，要作废得让管理员吊销；这里只删本机这份
        return true;
    }
    /** 状态目录里所有已登录的绑定（status / setup 用）。 */
    listCredentials() {
        const dir = join(this.dir, 'bindings');
        return readdirSync(dir)
            .filter(f => f.endsWith('.json'))
            .flatMap(f => {
            try {
                const c = JSON.parse(readFileSync(join(dir, f), 'utf8'));
                return c.localBotId && c.token ? [c] : [];
            }
            catch {
                return [];
            }
        });
    }
    /** 凭据文件的「戳」：login 在另一个进程里写了新凭据，运行中的插件靠它发现。 */
    credentialsStamp(localBotId) {
        try {
            const s = statSync(this.bindingPath(localBotId));
            return `${s.mtimeMs}:${s.size}`;
        }
        catch {
            return '';
        }
    }
    markRevoked(localBotId, reason) {
        const c = this.loadCredentials(localBotId);
        if (!c)
            return;
        this.saveCredentials({ ...c, revokedAt: this.now().toISOString(), revokedReason: reason });
    }
    /** 拿一个能用的实例编号：记录里的进程已经死了（或就是自己）才复用，否则新生成一个（母舰的租约会挡住重复的实例）。 */
    claimInstance(localBotId) {
        const c = this.loadCredentials(localBotId);
        if (!c)
            throw new Error(`${localBotId} 还没有登录`);
        const reusable = c.instance && (c.instancePid === process.pid || !pidAlive(c.instancePid));
        const instance = reusable ? c.instance : newInstance();
        if (instance !== c.instance || c.instancePid !== process.pid)
            this.saveCredentials({ ...c, instance, instancePid: process.pid });
        return instance;
    }
    // ---- 接入结果：每个 bot 一个文件 connections/<bot>.json（页面和命令行 login 都写这里；旧版的单个 connection.json 读得到、第一次写时并进来）----
    connectionPath = () => join(this.dir, 'connection.json'); // 旧版：只能有一个
    connectionFile = (localBotId) => join(this.dir, 'connections', `${keyOf(localBotId)}.json`);
    pendingPath = () => join(this.dir, 'pending-capability.json'); // 旧版：只能有一个
    pendingFile = (botId) => join(this.dir, 'pending-capabilities', `${keyOf(botId)}.json`);
    /** 目录里所有合法的记录，加上旧版单文件里的那一条（同一个 bot 以目录里的为准）。 */
    records(dir, legacy, valid, idOf, order) {
        const out = new Map();
        const read = (path) => {
            try {
                const v = readJson(path);
                if (v && valid(v))
                    out.set(idOf(v), out.get(idOf(v)) ?? v);
            }
            catch {
                /* 坏文件当没有 */
            }
        };
        const d = join(this.dir, dir);
        for (const f of existsSync(d) ? readdirSync(d).filter(n => n.endsWith('.json')).sort() : [])
            read(join(d, f));
        read(legacy);
        return [...out.values()].sort((x, y) => order(x).localeCompare(order(y)) || idOf(x).localeCompare(idOf(y)));
    }
    listConnections() {
        return this.records('connections', this.connectionPath(), c => typeof c.mothershipUrl === 'string' && typeof c.localBotId === 'string' && typeof c.motherBotId === 'string' && typeof c.capability === 'string' && typeof c.tokenSecret === 'string', c => c.localBotId, c => c.connectedAt ?? '');
    }
    /** 没给 bot = 第一个（旧版只有一个时的用法）。 */
    loadConnection(localBotId) {
        const all = this.listConnections();
        return localBotId === undefined ? all[0] : all.find(c => c.localBotId === localBotId);
    }
    saveConnection(c) {
        this.migrateLegacy('connection.json', 'connections', () => this.listConnections(), x => this.connectionFile(x.localBotId), c.localBotId, 'localBotId');
        writeAtomic(this.connectionFile(c.localBotId), `${JSON.stringify(c, null, 2)}\n`);
    }
    /** 没给 bot = 全部清掉（旧版只有一个时的用法）。 */
    clearConnection(localBotId) {
        this.migrateLegacy('connection.json', 'connections', () => this.listConnections(), x => this.connectionFile(x.localBotId), undefined, 'localBotId');
        for (const c of localBotId === undefined ? this.listConnections() : [{ localBotId }])
            rm(this.connectionFile(c.localBotId));
    }
    /** 旧版单文件里还有记录：先搬进目录（除了马上要被覆盖 / 删掉的那个），再删旧文件。 */
    migrateLegacy(legacyName, _dir, list, file, except, key) {
        const legacy = join(this.dir, legacyName);
        if (!existsSync(legacy))
            return;
        for (const x of list())
            if (!existsSync(file(x)) && x[key] !== except)
                writeAtomic(file(x), `${JSON.stringify(x, null, 2)}\n`);
        rm(legacy);
    }
    listPendings() {
        return this.records('pending-capabilities', this.pendingPath(), p => typeof p.botId === 'string' && typeof p.name === 'string' && typeof p.url === 'string' && typeof p.secretName === 'string', p => p.botId, p => p.at ?? '');
    }
    /** 没给 bot = 第一个。 */
    loadPending(botId) {
        const all = this.listPendings();
        return botId === undefined ? all[0] : all.find(p => p.botId === botId);
    }
    savePending(p) {
        this.migrateLegacy('pending-capability.json', 'pending-capabilities', () => this.listPendings(), x => this.pendingFile(x.botId), p.botId, 'botId');
        writeAtomic(this.pendingFile(p.botId), `${JSON.stringify(p, null, 2)}\n`);
    }
    /** 没给 bot = 全部清掉。 */
    clearPending(botId) {
        this.migrateLegacy('pending-capability.json', 'pending-capabilities', () => this.listPendings(), x => this.pendingFile(x.botId), undefined, 'botId');
        for (const p of botId === undefined ? this.listPendings() : [{ botId }])
            rm(this.pendingFile(p.botId));
    }
    // ---- 等管理员审核的接入 ----
    approvalPath = () => join(this.dir, 'pending-approval.json');
    disconnectPath = () => join(this.dir, 'pending-disconnect.json');
    provisionedPath = () => join(this.dir, 'provisioned-token.json');
    loadApproval() {
        try {
            const a = readJson(this.approvalPath());
            if (!(a && typeof a.deviceCode === 'string' && typeof a.mothershipUrl === 'string' && typeof a.localBotId === 'string' && typeof a.expiresAt === 'number' && (a.status === 'waiting' || a.status === 'denied' || a.status === 'expired' || a.status === 'delivered')))
                return undefined;
            // sentProfile 是后加的、只当「已同步的基线」用：格式不对就丢掉（退回读本机），免得把错的基线写进资料同步
            const p = a.sentProfile;
            if (p !== undefined && !(p && typeof p === 'object' && typeof p.name === 'string' && p.name !== '' && typeof p.description === 'string' && typeof p.avatar === 'string'))
                delete a.sentProfile;
            return a;
        }
        catch {
            return undefined;
        }
    }
    saveApproval(a) {
        writeAtomic(this.approvalPath(), `${JSON.stringify(a, null, 2)}\n`);
    }
    clearApproval() {
        try {
            unlinkSync(this.approvalPath());
        }
        catch {
            /* 本来就没有 */
        }
    }
    // ---- 断开：每个 bot 一个文件 pending-disconnects/<bot>.json（旧版的单个 pending-disconnect.json 读得到）----
    disconnectFile = (botId) => join(this.dir, 'pending-disconnects', `${keyOf(botId)}.json`);
    listDisconnects() {
        return this.records('pending-disconnects', this.disconnectPath(), d => typeof d.botId === 'string' && typeof d.capability === 'string' && typeof d.tokenSecret === 'string', d => d.botId, d => d.at ?? '');
    }
    /** 没给 bot = 第一个。 */
    loadDisconnect(botId) {
        const all = this.listDisconnects();
        return botId === undefined ? all[0] : all.find(d => d.botId === botId);
    }
    saveDisconnect(d) {
        this.migrateLegacy('pending-disconnect.json', 'pending-disconnects', () => this.listDisconnects(), x => this.disconnectFile(x.botId), d.botId, 'botId');
        writeAtomic(this.disconnectFile(d.botId), `${JSON.stringify(d, null, 2)}\n`);
    }
    /** 没给 bot = 全部清掉。 */
    clearDisconnect(botId) {
        this.migrateLegacy('pending-disconnect.json', 'pending-disconnects', () => this.listDisconnects(), x => this.disconnectFile(x.botId), undefined, 'botId');
        for (const d of botId === undefined ? this.listDisconnects() : [{ botId }])
            rm(this.disconnectFile(d.botId));
    }
    loadProvisioned() {
        try {
            const p = readJson(this.provisionedPath());
            return p && typeof p.keyId === 'string' ? p : undefined;
        }
        catch {
            return undefined;
        }
    }
    saveProvisioned(p) {
        writeAtomic(this.provisionedPath(), `${JSON.stringify(p, null, 2)}\n`);
    }
    clearProvisioned() {
        try {
            unlinkSync(this.provisionedPath());
        }
        catch {
            /* 本来就没有 */
        }
    }
    // ---- 同步状态 ----
    loadState(localBotId) {
        return { ...emptyState(), ...(readJson(this.statePath(localBotId)) ?? {}) };
    }
    saveState(localBotId, state) {
        writeAtomic(this.statePath(localBotId), `${JSON.stringify(state)}\n`);
    }
    // ---- DS Bot 里的 bot id ----
    /**
     * 配置里的 localBotId 常常写的是名字，成员在 DS Bot 里改名后按名字就找不到了；DS Bot 内部的 bot id 不会变。
     * login / setup / 绑定第一次解析成功时记下来，之后先按 id 找、再按名字找（按名字找到的和记录不同就更新）。
     */
    loadLocalId(localBotId) {
        const id = readJson(this.localIdPath(localBotId))?.id;
        return typeof id === 'string' && id ? id : undefined;
    }
    saveLocalId(localBotId, id) {
        writeAtomic(this.localIdPath(localBotId), `${JSON.stringify({ id })}\n`);
    }
    // ---- 名录资料快照 ----
    /**
     * 上次看到的 DS Bot 里的名字 / 简介 / 头像指纹（不是母舰那边的值：login 时 --name 覆盖过的名字，不会被 DS Bot 里没变的名字改回去）。
     * 单独一个文件：同步状态文件被好几个周期任务「读—改—写」，放在里面会被别的任务用旧内容盖掉。
     */
    loadProfile(localBotId) {
        return readJson(this.profilePath(localBotId));
    }
    saveProfile(localBotId, snap) {
        writeAtomic(this.profilePath(localBotId), `${JSON.stringify(snap)}\n`);
    }
    // ---- 会话日志 ----
    /** 读到会话文件的哪里了。单独一个文件（理由同名录资料快照：不能被别的周期任务用旧内容盖掉）。 */
    loadPromptCursor(localBotId) {
        const c = readJson(this.promptCursorPath(localBotId));
        return c && typeof c.conversation === 'string' && typeof c.seq === 'number' && typeof c.offset === 'number' && typeof c.mtimeMs === 'number' && typeof c.size === 'number' ? c : undefined;
    }
    savePromptCursor(localBotId, cursor) {
        writeAtomic(this.promptCursorPath(localBotId), `${JSON.stringify(cursor)}\n`);
    }
    /** 成员在「接入母舰」页面里对「上传我对 bot 说的话」的选择：没选过 = undefined（默认打开）。at = 改的时刻（毫秒）：重新打开之前打的字不传。 */
    loadPromptPref() {
        const v = readJson(this.promptPrefPath());
        return v && typeof v.enabled === 'boolean' ? { enabled: v.enabled, at: typeof v.at === 'number' ? v.at : 0 } : undefined;
    }
    savePromptPref(enabled) {
        const pref = { enabled, at: this.now().getTime() };
        writeAtomic(this.promptPrefPath(), `${JSON.stringify(pref)}\n`);
        return pref;
    }
    /** 成员在「接入母舰」页面里对「普通会话也能用母舰」的选择：没选过 = undefined（默认打开）。 */
    loadSessionMcpPref() {
        const v = readJson(this.sessionMcpPrefPath());
        return v && typeof v.enabled === 'boolean' ? v.enabled : undefined;
    }
    saveSessionMcpPref(enabled) {
        writeAtomic(this.sessionMcpPrefPath(), `${JSON.stringify({ enabled, at: this.now().getTime() })}\n`);
    }
    // ---- 每日记忆快照 ----
    /** 上次交到哪一天、当时的内容指纹（没变化就不再交）。单独一个文件（理由同名录资料快照）。 */
    loadSnapshotState(localBotId) {
        const v = readJson(this.snapshotPath(localBotId));
        return { ...(typeof v?.lastDate === 'string' ? { lastDate: v.lastDate } : {}), ...(typeof v?.lastHash === 'string' ? { lastHash: v.lastHash } : {}) };
    }
    saveSnapshotState(localBotId, state) {
        writeAtomic(this.snapshotPath(localBotId), `${JSON.stringify(state)}\n`);
    }
    // ---- 新 bot 自动接入 ----
    /** optOut = 成员在「接入母舰」页标了「不接入」的 DS Bot 里的 bot id；attempted = 已经自动申请过一次的（被拒绝后不再自动重试，要接入请在页面里手动申请）。 */
    loadAutoJoin() {
        const v = readJson(this.autoJoinPath());
        const ids = (x) => (Array.isArray(x) ? x.filter((i) => typeof i === 'string').slice(0, 200) : []);
        return { optOut: ids(v?.optOut), attempted: ids(v?.attempted) };
    }
    saveAutoJoin(state) {
        writeAtomic(this.autoJoinPath(), `${JSON.stringify(state)}\n`);
    }
    // ---- 防回环登记簿 ----
    /** 在「向本机 DS Bot 写一条记忆」之前登记：这条写入会在 journal 里留下一行，扫描时认出来就不当成新提议。 */
    echoAdd(localBotId, fp) {
        appendFileSync(this.echoPath(localBotId), `+${fp}\t${this.now().getTime()}\n`, { mode: 0o600 });
    }
    /** 写入失败了：撤销登记。 */
    echoUndo(localBotId, fp) {
        appendFileSync(this.echoPath(localBotId), `-${fp}\n`, { mode: 0o600 });
    }
    /** 读出当前还没被消耗的登记（过期的不算）。扫描一批 journal 前读一次，扫完把消耗的写回。 */
    echoLoad(localBotId) {
        const path = this.echoPath(localBotId);
        let text;
        try {
            text = readFileSync(path, 'utf8');
        }
        catch (error) {
            if (error.code === 'ENOENT')
                return new Map();
            throw error;
        }
        const lines = text.split('\n').filter(Boolean);
        const cutoff = this.now().getTime() - ECHO_TTL_MS;
        const counts = new Map();
        for (const line of lines) {
            const fp = line.slice(1, 25);
            if (line[0] === '+') {
                const at = Number(line.split('\t')[1] ?? 0);
                if (at >= cutoff)
                    counts.set(fp, (counts.get(fp) ?? 0) + 1);
            }
            else if (line[0] === '-') {
                const left = (counts.get(fp) ?? 0) - 1;
                if (left > 0)
                    counts.set(fp, left);
                else
                    counts.delete(fp);
            }
        }
        if (lines.length > ECHO_COMPACT_LINES) {
            const at = this.now().getTime();
            writeAtomic(path, [...counts].flatMap(([fp, n]) => Array.from({ length: n }, () => `+${fp}\t${at}\n`)).join(''));
        }
        return counts;
    }
    echoConsume(localBotId, fps) {
        if (fps.length > 0)
            appendFileSync(this.echoPath(localBotId), fps.map(fp => `-${fp}\n`).join(''), { mode: 0o600 });
    }
}
