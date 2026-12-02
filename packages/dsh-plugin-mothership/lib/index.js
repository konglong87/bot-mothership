import { appendFileSync, chmodSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { startBinding } from "./binding.js";
import { parseConfig } from "./config.js";
import { DsBotClient } from "./dsbot.js";
import { MothershipClient } from "./mothership.js";
import { PluginStore } from "./store.js";
/**
 * DSH 母舰插件（cordis 插件）：跟着 DSH 一起启停。profile 的 cordis.patch.yml 里在 `- insert:` 下加一行（见 cordis.patch.yml 和 README）。
 * 每个绑定一个常驻运行器：推送长连接（占租约）→ 唤醒 / 通知；令牌续期；个人记忆备份；团队记忆双向同步。
 */
export const name = 'bot-team-dsh-mothership';
export function startRuntime(cfg, opts) {
    const store = new PluginStore(cfg.stateDir, opts.now ? () => new Date(opts.now()) : undefined);
    const mothership = new MothershipClient({ url: cfg.mothershipUrl, ...(opts.fetch ? { fetch: opts.fetch } : {}) });
    const dsBot = new DsBotClient({ apiUrl: cfg.dsBot.apiUrl, apiToken: cfg.dsBot.apiToken, ...(opts.fetch ? { fetch: opts.fetch } : {}) });
    const bindings = cfg.bindings.map(binding => startBinding({ binding, mothershipUrl: cfg.mothershipUrl, store, mothership, dsBot, dsHome: cfg.dsHome, settings: cfg.settings, teamCarrier: binding.localBotId === cfg.teamBinding, branding: cfg.branding, log: opts.log, ...(opts.now ? { now: opts.now } : {}) }));
    return {
        bindings,
        status: () => bindings.map(b => b.status()),
        stop: async () => {
            await Promise.allSettled(bindings.map(b => b.stop()));
        }
    };
}
const WARN = /fail|error|revoked|gave-up|exhausted|denied|wrong|unreadable|rate-limited/;
const LOG_MAX_BYTES = 2 * 1024 * 1024;
/** 日志同时写 DSH 的 logger（有的话）和插件自己的文件（JSON 行，带时间；超过 2 MB 轮转成 .1）。日志里不会有令牌：各处只记 id、状态码、计数。 */
export function makeLog(ctx, logFile = null) {
    const logger = typeof ctx.logger === 'function' ? ctx.logger('mothership') : undefined;
    if (logFile)
        mkdirSync(dirname(logFile), { recursive: true, mode: 0o700 });
    return entry => {
        const line = JSON.stringify(entry);
        const level = WARN.test(String(entry.ev)) || entry.ok === false ? 'warn' : 'info';
        const write = logger?.[level];
        if (write)
            write.call(logger, line);
        else if (!logFile)
            console.log(`${new Date().toISOString()} [mothership] ${line}`);
        if (logFile) {
            try {
                if ((statSync(logFile, { throwIfNoEntry: false })?.size ?? 0) > LOG_MAX_BYTES)
                    renameSync(logFile, `${logFile}.1`);
                appendFileSync(logFile, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`, { mode: 0o600 });
                chmodSync(logFile, 0o600);
            }
            catch {
                /* 日志写不了不影响工作 */
            }
        }
    };
}
export function apply(ctx, rawConfig) {
    const cfg = parseConfig(rawConfig ?? {}, process.env); // 配置有误直接抛错：插件激活失败，DSH 会显示原因
    const log = makeLog(ctx, cfg.logFile);
    const start = () => {
        const runtime = startRuntime(cfg, { log });
        log({ ev: 'plugin.start', mothership: cfg.mothershipUrl, bindings: cfg.bindings.map(b => `${b.localBotId}→${b.motherBotId}`), stateDir: cfg.stateDir });
        return () => {
            void runtime.stop().then(() => log({ ev: 'plugin.stop' }));
        };
    };
    if (typeof ctx.effect === 'function')
        ctx.effect(start);
    else
        start();
}
