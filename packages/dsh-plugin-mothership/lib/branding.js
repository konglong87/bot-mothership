import { oneLine } from "./texts.js";
const MAX = 20;
/** 品牌词：去掉会破坏 Markdown 的字符（方括号、反引号、尖括号、反斜杠），压成一行，截断；空的当没设。 */
export const brandWord = (v) => {
    if (typeof v !== 'string')
        return undefined;
    const s = oneLine(v.replace(/[[\]`<>\\*_~]/g, ''), MAX);
    return s || undefined;
};
/** 插件配置里的 `branding`（可以没有）：两个字段各自可选。 */
export const parseBranding = (raw) => {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw))
        return {};
    const r = raw;
    const name = brandWord(r.name);
    const botTerm = brandWord(r.botTerm);
    return { ...(name ? { name } : {}), ...(botTerm ? { botTerm } : {}) };
};
/** 配置优先，其次母体给的。 */
export const mergeBrand = (configured, remote) => {
    const name = configured.name ?? remote?.name;
    const botTerm = configured.botTerm ?? remote?.botTerm;
    return { ...(name ? { name } : {}), ...(botTerm ? { botTerm } : {}) };
};
/**
 * 把品牌解析成一个取值函数：配置里两项都有就不问母体；否则问一次（成功或 404 = 没配置，缓存到会话结束；
 * 失败 = 先用默认值，10 分钟后下次用到时再试）。peek() 不发请求，只返回现在已知的。失败只记日志，不影响别的功能。
 */
export function brandResolver(o) {
    const now = o.now ?? Date.now;
    const complete = o.configured.name !== undefined && o.configured.botTerm !== undefined;
    let remote;
    let done = false;
    let failedAt = -Infinity;
    let inflight;
    const load = async () => {
        try {
            const r = await o.fetch();
            remote = parseBranding(r);
            done = true;
        }
        catch (error) {
            failedAt = now();
            o.log?.({ ev: 'branding.failed', error: error.message });
        }
    };
    return {
        get: async () => {
            if (!complete && !done && now() - failedAt > 600_000)
                await (inflight ??= load().finally(() => (inflight = undefined)));
            return mergeBrand(o.configured, remote);
        },
        /** 现在已知的（不发请求）：同步的地方用，例如管理员操作的提示。 */
        peek: () => mergeBrand(o.configured, remote)
    };
}
