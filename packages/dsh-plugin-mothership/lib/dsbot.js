import { HttpFailure } from "./types.js";
const retryAfter = (res) => {
    const v = Number(res.headers.get('retry-after'));
    return Number.isFinite(v) && v > 0 ? v * 1000 : undefined;
};
export class DsBotClient {
    baseOf;
    doFetch;
    token;
    constructor(opts) {
        const url = opts.apiUrl;
        this.baseOf = typeof url === 'function' ? () => url().replace(/\/+$/, '') : () => url.replace(/\/+$/, '');
        this.token = opts.apiToken;
        this.doFetch = opts.fetch ?? fetch;
    }
    async call(what, method, path, body, headers = {}) {
        const res = await this.doFetch(`${this.baseOf()}${path}`, {
            method,
            headers: { authorization: `Bearer ${this.token()}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
            ...(body !== undefined ? { body: JSON.stringify(body) } : {})
        });
        const text = await res.text().catch(() => '');
        let value;
        try {
            value = text ? JSON.parse(text) : undefined;
        }
        catch {
            value = text;
        }
        if (!res.ok) {
            const err = value?.error;
            throw new HttpFailure(what, res.status, err ?? value, retryAfter(res));
        }
        return { status: res.status, value: value };
    }
    async health() {
        return (await this.info()).ok;
    }
    /** 本机 API 通不通，以及它自报的版本（0.4.3 的 /v1/health 带不带 version 不确定，没有就是 null）。 */
    async info() {
        try {
            const { value } = await this.call('health', 'GET', '/v1/health');
            const v = value && typeof value === 'object' ? value.version : undefined;
            return { ok: true, version: typeof v === 'string' && v.length <= 60 ? v : null };
        }
        catch {
            return { ok: false, version: null };
        }
    }
    /**
     * 本机 API 起来了没有：up = 通了；unauthorized = 通了但令牌不被认（401 / 403，等也没用，别当成「还没起来」）；down = 连不上（还没起来、API 没打开）。
     */
    async reachable() {
        try {
            await this.call('health', 'GET', '/v1/health');
            return 'up';
        }
        catch (error) {
            if (error instanceof HttpFailure)
                return error.status === 401 || error.status === 403 ? 'unauthorized' : 'up';
            return 'down';
        }
    }
    /** DS Bot 里所有的 bot（「接入母舰」页面让成员选；isMain = 主 bot，默认选它）。出错（401、连不上）照常抛。 */
    async listBots() {
        const { value } = await this.call('bots', 'GET', '/v1/bots');
        return value.bots.map(b => ({ id: b.id, name: b.name, role: b.role ?? '', isMain: b.isMain === true }));
    }
    /** 按 id 或名字找 bot，返回 DS Bot 里的 bot id。 */
    async resolveBot(idOrName) {
        const { value } = await this.call('bots', 'GET', '/v1/bots');
        const hit = value.bots.find(b => b.id === idOrName) ?? value.bots.find(b => b.name === idOrName);
        if (!hit)
            throw new Error(`DS Bot 里没有 bot：${idOrName}（有：${value.bots.map(b => b.name).join('、') || '无'}）`);
        return { id: hit.id, name: hit.name, role: hit.role ?? '' };
    }
    /** 唤醒/通知。同一个幂等键 + 同一段文字 = DS Bot 返回第一次的结果（不会重复起任务）。 */
    async send(botId, input, idempotencyKey) {
        const { status, value } = await this.call('send', 'POST', `/v1/bots/${encodeURIComponent(botId)}/messages`, { text: input.text, mode: input.mode, ...(input.title ? { title: input.title } : {}), ...(input.waitSeconds ? { wait: input.waitSeconds } : {}) }, { 'idempotency-key': idempotencyKey });
        return { run: value, http: status };
    }
    async listRuns(botId, limit = 200) {
        const { value } = await this.call('runs', 'GET', `/v1/runs?targetId=${encodeURIComponent(botId)}&limit=${limit}`);
        return value.runs;
    }
    async cancelRun(runId) {
        await this.call('cancel', 'POST', `/v1/runs/${encodeURIComponent(runId)}/cancel`, {});
    }
    // ---- 个人记忆（scope=own）----
    async botMemory(botId) {
        const { value } = await this.call('memory', 'GET', `/v1/bots/${encodeURIComponent(botId)}/memory?scope=own`);
        return value.entries;
    }
    async botMemoryAdd(botId, text, topic) {
        await this.call('memory.add', 'POST', `/v1/bots/${encodeURIComponent(botId)}/memory`, { text, ...(topic ? { topic } : {}), scope: 'own' });
    }
    async botMemoryEdit(botId, entryId, text) {
        await this.call('memory.edit', 'PATCH', `/v1/bots/${encodeURIComponent(botId)}/memory/${encodeURIComponent(entryId)}`, { text, scope: 'own' });
    }
    async botMemoryDelete(botId, entryId) {
        await this.call('memory.delete', 'DELETE', `/v1/bots/${encodeURIComponent(botId)}/memory/${encodeURIComponent(entryId)}`);
    }
    // ---- 团队记忆 ----
    async teamMemory() {
        const { value } = await this.call('team.memory', 'GET', '/v1/team/memory');
        return value.entries;
    }
    async teamMemoryAdd(text, topic) {
        const { value } = await this.call('team.add', 'POST', '/v1/team/memory', { text, ...(topic ? { topic } : {}) });
        return value.entry;
    }
    async teamMemoryEdit(entryId, text) {
        await this.call('team.edit', 'PATCH', `/v1/team/memory/${encodeURIComponent(entryId)}`, { text });
    }
    async teamMemoryDelete(entryId) {
        await this.call('team.delete', 'DELETE', `/v1/team/memory/${encodeURIComponent(entryId)}`);
    }
}
