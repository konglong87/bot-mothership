import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseBranding } from "./branding.js";
import { SECRET_NAME, defaultSecretName, discoverApiUrl } from "./dsfiles.js";
export const DEFAULT_SETTINGS = {
    wake: { coalesceMs: 80, maxPerMinute: 6, waitSeconds: 60, rewakeCooldownMs: 45_000, maxWakesPerMessage: 5, maxNoticeWakesPerMessage: 1, notice: 'chat', broadcast: 'chat' },
    memory: { personal: true, team: true, intervalMs: 30_000, teamPullIntervalMs: 300_000, proposalCheckMs: 10_000, proposeExisting: false },
    token: { refreshBeforeMs: null, checkIntervalMs: 60_000 },
    janitor: { intervalMs: 600_000, staleRunMs: 1_800_000 },
    health: { intervalMs: 300_000, settleMs: 20_000, activityMs: 30_000, dsh: '', dsBot: '' },
    push: { backoffInitialMs: 500, backoffMaxMs: 30_000, leaseHeldWaitMs: 15_000 },
    dsApi: { retryInitialMs: 1_000, retryMaxMs: 15_000, waitMs: 180_000 },
    profile: { intervalMs: 600_000 },
    promptLog: { enabled: true, intervalMs: 30_000, sessionsDir: '' },
    diagnostics: { minIntervalMs: 600_000 },
    credentialPollMs: 5_000,
    mirrorCheckMs: 600_000,
    mirrorRetryMs: 5_000
};
export const DEFAULT_DS_API = 'http://127.0.0.1:17830';
export class ConfigError extends Error {
    constructor(message) {
        super(`母舰插件配置有误：${message}`);
        this.name = 'ConfigError';
    }
}
export const expandHome = (p) => (p === '~' ? homedir() : p.startsWith('~/') ? join(homedir(), p.slice(2)) : p);
/** 状态目录和 DS Bot 数据目录的默认位置。 */
export function defaultDirs(env, overrides = {}) {
    const dshHome = env.DSH_HOME ? expandHome(env.DSH_HOME) : join(homedir(), '.dsh');
    return { stateDir: expandHome(overrides.stateDir ?? join(dshHome, 'mothership')), dsHome: expandHome(overrides.dsHome ?? join(dshHome, 'bot')) };
}
export function tokenReader(opts, envVars) {
    return () => {
        const value = opts.env ? envVars[opts.env] : readFileSync(expandHome(opts.file), 'utf8');
        const token = (value ?? '').trim();
        if (!token)
            throw new Error(opts.env ? `环境变量 ${opts.env} 是空的（DS Bot 本机 API 令牌）` : `${opts.file} 是空的（DS Bot 本机 API 令牌）`);
        return token;
    };
}
const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
function section(raw, key, base) {
    const given = isObj(raw) ? raw[key] : undefined;
    if (given === undefined)
        return base;
    if (!isObj(given))
        throw new ConfigError(`${String(key)} 要是一个对象`);
    const merged = { ...base };
    for (const [k, v] of Object.entries(given)) {
        if (!(k in merged))
            throw new ConfigError(`${String(key)}.${k} 不是认识的选项（有：${Object.keys(merged).join('、')}）`);
        const want = merged[k] === null ? 'number' : typeof merged[k];
        if (typeof v !== want && !(merged[k] === null && v === null))
            throw new ConfigError(`${String(key)}.${k} 要是 ${want}`);
        merged[k] = v;
    }
    return merged;
}
export function parseConfig(raw, env = process.env) {
    if (!isObj(raw))
        throw new ConfigError('config 要是一个对象');
    const mothershipUrl = typeof raw.mothershipUrl === 'string' ? raw.mothershipUrl.trim().replace(/\/+$/, '') : '';
    // 两项都没写 = 还没接入，不报错：进入「待接入」，由「接入母舰」页面写入；只写了一项才是配置有误
    const configured = raw.mothershipUrl !== undefined || raw.bindings !== undefined;
    if (configured && !/^https?:\/\//.test(mothershipUrl))
        throw new ConfigError('mothershipUrl 要写成 http(s)://…');
    const dirs = defaultDirs(env, { ...(typeof raw.stateDir === 'string' ? { stateDir: raw.stateDir } : {}) });
    const ds = isObj(raw.dsBot) ? raw.dsBot : {};
    const dsHome = expandHome(typeof ds.home === 'string' ? ds.home : dirs.dsHome);
    const apiTokenEnv = typeof ds.apiTokenEnv === 'string' ? ds.apiTokenEnv : undefined;
    const apiTokenFile = typeof ds.apiTokenFile === 'string' ? ds.apiTokenFile : join(dirs.stateDir, 'ds-bot-api.token');
    if (configured && (!Array.isArray(raw.bindings) || raw.bindings.length === 0))
        throw new ConfigError('bindings 至少要有一个：[{ localBotId, motherBotId }]');
    const bindings = (configured ? raw.bindings : []).map((b, i) => {
        if (!isObj(b))
            throw new ConfigError(`bindings[${i}] 要是一个对象`);
        for (const f of ['localBotId', 'motherBotId'])
            if (typeof b[f] !== 'string' || !b[f].trim())
                throw new ConfigError(`bindings[${i}].${f} 必填`);
        const tokenSecret = typeof b.tokenSecret === 'string' ? b.tokenSecret : defaultSecretName(b.motherBotId.trim());
        if (!SECRET_NAME.test(tokenSecret))
            throw new ConfigError(`bindings[${i}].tokenSecret「${tokenSecret}」不合法：要 A-Z 开头，只含大写字母数字下划线，最长 64`);
        const capability = typeof b.capability === 'string' ? b.capability : 'mothership';
        if (!/^[A-Za-z0-9_-]{1,32}$/.test(capability))
            throw new ConfigError(`bindings[${i}].capability「${capability}」不合法：[A-Za-z0-9_-]{1,32}`);
        return { localBotId: b.localBotId.trim(), motherBotId: b.motherBotId.trim(), tokenSecret, capability };
    });
    for (const [field, label] of [['localBotId', '本机 bot'], ['motherBotId', '母舰 bot'], ['tokenSecret', 'tokenSecret'], ['capability', '能力名']]) {
        const seen = new Set();
        for (const b of bindings) {
            if (seen.has(b[field]))
                throw new ConfigError(`${label}「${b[field]}」在多个绑定里重复了${field === 'capability' ? '（一个 DS Bot 里能力名是全局唯一的：多个绑定要给不同的 capability）' : ''}`);
            seen.add(b[field]);
        }
    }
    const teamBinding = typeof raw.teamBinding === 'string' ? raw.teamBinding : bindings[0]?.localBotId;
    if (configured && !bindings.some(b => b.localBotId === teamBinding))
        throw new ConfigError(`teamBinding「${teamBinding}」不在 bindings 里`);
    const settings = {
        wake: section(raw, 'wake', DEFAULT_SETTINGS.wake),
        memory: section(raw, 'memory', DEFAULT_SETTINGS.memory),
        token: section(raw, 'token', DEFAULT_SETTINGS.token),
        janitor: section(raw, 'janitor', DEFAULT_SETTINGS.janitor),
        health: section(raw, 'health', DEFAULT_SETTINGS.health),
        push: section(raw, 'push', DEFAULT_SETTINGS.push),
        profile: section(raw, 'profile', DEFAULT_SETTINGS.profile),
        dsApi: section(raw, 'dsApi', DEFAULT_SETTINGS.dsApi),
        promptLog: section(raw, 'promptLog', DEFAULT_SETTINGS.promptLog),
        diagnostics: section(raw, 'diagnostics', DEFAULT_SETTINGS.diagnostics),
        credentialPollMs: typeof raw.credentialPollMs === 'number' ? raw.credentialPollMs : DEFAULT_SETTINGS.credentialPollMs,
        mirrorCheckMs: typeof raw.mirrorCheckMs === 'number' ? raw.mirrorCheckMs : DEFAULT_SETTINGS.mirrorCheckMs,
        mirrorRetryMs: typeof raw.mirrorRetryMs === 'number' ? raw.mirrorRetryMs : DEFAULT_SETTINGS.mirrorRetryMs
    };
    if (settings.wake.notice !== 'chat' && settings.wake.notice !== 'off')
        throw new ConfigError('wake.notice 只能是 chat 或 off');
    if (settings.wake.broadcast !== 'chat' && settings.wake.broadcast !== 'off')
        throw new ConfigError('wake.broadcast 只能是 chat 或 off');
    const apiUrlText = (typeof ds.apiUrl === 'string' ? ds.apiUrl : DEFAULT_DS_API).replace(/\/+$/, '');
    return {
        configured,
        mothershipUrl,
        stateDir: dirs.stateDir,
        dsHome,
        dsBot: { apiUrl: (typeof ds.apiUrl === 'string' ? ds.apiUrl : DEFAULT_DS_API).replace(/\/+$/, ''), apiUrlGiven: typeof ds.apiUrl === 'string', apiUrlNow: () => (typeof ds.apiUrl === 'string' ? apiUrlText : (discoverApiUrl(dsHome) ?? apiUrlText)), apiTokenGiven: apiTokenEnv !== undefined || typeof ds.apiTokenFile === 'string', apiToken: tokenReader({ ...(apiTokenEnv ? { env: apiTokenEnv } : { file: apiTokenFile }) }, env) },
        bindings,
        teamBinding,
        branding: parseBranding(raw.branding),
        logFile: raw.logFile === false ? null : expandHome(typeof raw.logFile === 'string' ? raw.logFile : join(dirs.stateDir, 'plugin.log')),
        settings
    };
}
