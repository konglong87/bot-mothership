import { oneLine } from "./texts.js";
import { admit, isRemoteHost, readJson, send } from "./web.js";
/**
 * 右侧栏「母舰」标签页的 Host 一半：浏览器那一半（client.js）只和本机的这几条小路由说话，令牌留在这里。
 *
 *   GET  /plugins-config/mothership-panel/state                         { available, reason?, revs }  便宜：不碰网络（页面每几秒问一次，只看 rev 变没变）
 *   GET  /plugins-config/mothership-panel/views                         视图清单（母舰按身份给）
 *   GET  /plugins-config/mothership-panel/view?id=&filter=&q=&bot=      一个视图的数据 { rev, columns?, items, actions? }（bot = 只看和这个 bot 有关的任务）
 *   GET  /plugins-config/mothership-panel/detail?view=&item=             一个条目的详情 { detail }（只有元数据）
 *   POST /plugins-config/mothership-panel/action                        { view, item?, action, input }：点按钮
 *   GET  /plugins-config/mothership-panel/options?view=&action=&field=&item=   combo 字段打开表单时现取的选项 { options: [{ value, label }] }
 *
 * 母舰的 /v1/push 推来 `view { id, rev }`，binding 把它交给 onView：记下最新的 rev，页面下次问 state 就看得到。
 * 母舰太旧（/v1/public/info 的 features 里没有 panel）= available:false，页面不显示这个标签页。
 */
export const PANEL_PREFIX = '/plugins-config/mothership-panel';
export const PANEL_ROUTES = ['state', 'views', 'view', 'action', 'options', 'detail'];
const FEATURES_TTL_MS = 60_000;
/** 团队名在后台改了以后，最多这么久之内各处的名字跟着变（点面板的刷新按钮马上变）。 */
const BRAND_TTL_MS = 15_000;
const BRAND_MAX = 40;
const VIEW_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const NAME_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export class PanelHost {
    deps;
    revs = new Map();
    features;
    brand;
    brandState;
    constructor(deps) {
        this.deps = deps;
    }
    now() {
        return (this.deps.now ?? Date.now)();
    }
    /** 母舰推来的 view 事件。 */
    onView(event) {
        if (typeof event.id === 'string' && VIEW_ID.test(event.id) && typeof event.rev === 'string' && event.rev.length <= 64)
            this.revs.set(event.id, event.rev);
    }
    async supported() {
        if (!this.features || this.now() - this.features.at > FEATURES_TTL_MS)
            this.features = { at: this.now(), value: await this.deps.features().catch(() => []) };
        return this.features.value.includes('panel');
    }
    /** 记下这次取团队名的结果：原因变了才记一条 brand.fetch-failed，从失败恢复记一条 brand.recovered（日志里没有令牌和完整地址）。 */
    noteBrand(next) {
        const prev = this.brandState;
        this.brandState = next;
        if (!next.ok) {
            if (prev?.ok === false && prev.reason === next.reason)
                return;
            this.deps.log?.({ ev: 'brand.fetch-failed', reason: next.reason, ...(next.code ? { code: next.code } : {}) });
        }
        else if (prev?.ok === false) {
            this.deps.log?.({ ev: 'brand.recovered', from: prev.reason });
        }
    }
    /** 团队名：一行、最多 40 个字；取不到或是空的 = undefined。缓存 15 秒（fresh = 点了刷新，不用缓存）。 */
    async brandName(fresh = false) {
        if (!this.deps.brandName)
            return undefined;
        if (fresh || !this.brand || this.now() - this.brand.at > BRAND_TTL_MS) {
            let name;
            let failure;
            try {
                const raw = await this.deps.brandName(fresh);
                if (raw !== null && typeof raw === 'object')
                    ({ name, failure } = raw);
                else
                    name = raw;
            }
            catch (error) {
                failure = { reason: 'network', code: errorClass(error) };
            }
            const value = typeof name === 'string' ? [...oneLine(name, 200)].slice(0, BRAND_MAX).join('').trim() : '';
            this.brand = { at: this.now(), value: value || undefined };
            this.noteBrand(value ? { ok: true } : { ok: false, ...(failure ?? { reason: 'no-name' }) });
        }
        return this.brand.value;
    }
    /**
     * 团队名现在取得到吗（随诊断上报）：没接入 = no-binding；其余看最近一次取的结果（15 秒内用缓存，没取过就现在取一次）。
     * 没有取名字的办法（没给 brandName）= 正常。
     */
    async brandStatus() {
        if (!this.deps.source()) {
            this.noteBrand({ ok: false, reason: 'no-binding' });
            return this.brandState;
        }
        await this.brandName();
        return this.brandState ?? { ok: true };
    }
    async state(fresh = false) {
        const revs = Object.fromEntries(this.revs);
        const src = this.deps.source();
        if (!src) {
            this.noteBrand({ ok: false, reason: 'no-binding' }); // 没接入就没有地址可问：不会取名字，原因也要留一条
            return { available: false, reason: 'not-connected', revs };
        }
        const brand = await this.brandName(fresh);
        const withBrand = (s) => (brand ? { ...s, brand } : s);
        if (!(await this.supported()))
            return withBrand({ available: false, reason: 'unsupported', revs });
        if (!src.online)
            return withBrand({ available: false, reason: 'offline', revs });
        return withBrand({ available: true, bot: src.motherBotId, revs });
    }
    async call(method, path, body) {
        const src = this.deps.source();
        if (!src)
            return { status: 503, value: { error: 'not_connected', message: '这台电脑还没有接入母舰。' } };
        try {
            return await src.api(method, path, body);
        }
        catch {
            return { status: 502, value: { error: 'unreachable', message: '暂时连不上母舰。' } };
        }
    }
    views() {
        return this.call('GET', '/v1/panel/views');
    }
    view(id, filter, q, bot) {
        if (!VIEW_ID.test(id))
            return Promise.resolve({ status: 400, value: { error: 'bad_input', message: '视图编号不对。' } });
        const query = new URLSearchParams({ filter: filter === 'mine' ? 'mine' : 'all' });
        if (q)
            query.set('q', q.slice(0, 100));
        if (bot && NAME_ID.test(bot))
            query.set('bot', bot);
        return this.call('GET', `/v1/panel/views/${id}?${query}`);
    }
    detail(view, item) {
        if (!NAME_ID.test(view) || !item || item.length > 120)
            return Promise.resolve({ status: 400, value: { error: 'bad_input', message: '参数不对。' } });
        return this.call('GET', `/v1/panel/detail?${new URLSearchParams({ view, item })}`);
    }
    options(view, action, field, item) {
        if (![view, action, field].every(v => NAME_ID.test(v)) || (item !== undefined && item.length > 120))
            return Promise.resolve({ status: 400, value: { error: 'bad_input', message: '参数不对。' } });
        const query = new URLSearchParams({ view, action, field });
        if (item)
            query.set('item', item);
        return this.call('GET', `/v1/panel/options?${query}`);
    }
    action(body) {
        return this.call('POST', '/v1/panel/actions', body);
    }
}
/** 一条路由的处理函数：先过和「接入母舰」页面同样的围栏（本机、回环 Host、同源、JSON、DSH 的准入检查）。 */
export function panelRouteHandler(name, host, hostGate) {
    const method = name === 'action' ? 'POST' : 'GET';
    return (req, res) => {
        void (async () => {
            const gated = hostGate !== undefined && (hostGate.available?.() ?? true);
            const rejection = gated ? hostGate(req) : undefined;
            const refuse = (code) => send(res, code, { ok: false, message: code === 401 ? '需要先登录 DSH：请重新打开 DSH 的网址。' : '这个请求来自不受信任的地址，已拒绝。' });
            if (gated && rejection !== undefined && isRemoteHost(req))
                return refuse(rejection);
            const verdict = admit(req, { dshAdmitted: gated && rejection === undefined });
            if (!verdict.ok)
                return send(res, verdict.status, { ok: false, message: verdict.message });
            if (rejection !== undefined)
                return refuse(rejection);
            if (req.method !== method && !(method === 'GET' && req.method === 'HEAD'))
                return send(res, 405, { ok: false, message: '不支持这种请求。' }, { allow: method });
            try {
                if (name === 'state')
                    return send(res, 200, await host.state(new URL(req.url ?? '/', 'http://x').searchParams.get('fresh') === '1'));
                if (name === 'views') {
                    const r = await host.views();
                    return send(res, r.status, r.value);
                }
                if (name === 'view') {
                    const q = new URL(req.url ?? '/', 'http://x').searchParams;
                    const r = await host.view(q.get('id') ?? '', q.get('filter') ?? 'all', q.get('q') ?? '', q.get('bot') ?? undefined);
                    return send(res, r.status, r.value);
                }
                if (name === 'detail') {
                    const q = new URL(req.url ?? '/', 'http://x').searchParams;
                    const r = await host.detail(q.get('view') ?? '', q.get('item') ?? '');
                    return send(res, r.status, r.value);
                }
                if (name === 'options') {
                    const q = new URL(req.url ?? '/', 'http://x').searchParams;
                    const r = await host.options(q.get('view') ?? '', q.get('action') ?? '', q.get('field') ?? '', q.get('item') ?? undefined);
                    return send(res, r.status, r.value);
                }
                const body = await readJson(req);
                if (!body.ok)
                    return send(res, 400, { ok: false, message: '请求内容不对。' });
                const r = await host.action(body.value);
                return send(res, r.status, r.value);
            }
            catch {
                return send(res, 500, { ok: false, message: '插件出错了，请稍后再试。' });
            }
        })();
    };
}
const CLASS_RE = /^[A-Z][A-Z0-9_]{2,31}$/;
/** 网络错误只留类别：先看错误码（Node 的 fetch 把它放在 cause 里，例如 ECONNREFUSED），再看错误名；不带 message（里面可能有地址）。 */
function errorClass(error) {
    const code = error?.cause?.code ?? error?.code;
    if (typeof code === 'string' && CLASS_RE.test(code))
        return code;
    const name = error?.name;
    return typeof name === 'string' && /^[A-Za-z]{2,32}$/.test(name) ? name : 'UNKNOWN';
}
/**
 * 母舰公开信息里的 features 和团队名（GET /v1/public/info，不需要令牌）；5 秒没回超时。
 * 从不抛：失败时 features 是空，failure 带出原因——timeout / network（附错误类别）/ http-<状态码> / bad-json / no-name（母舰没给团队名）。
 */
export async function fetchPublicInfo(mothershipUrl, doFetch = fetch) {
    let res;
    try {
        res = await doFetch(`${mothershipUrl.replace(/\/+$/, '')}/v1/public/info`, { signal: AbortSignal.timeout(5000) });
    }
    catch (error) {
        const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError';
        return { features: [], failure: timedOut ? { reason: 'timeout' } : { reason: 'network', code: errorClass(error) } };
    }
    if (!res.ok)
        return { features: [], failure: { reason: `http-${Number.isInteger(res.status) ? res.status : 0}` } };
    const info = (await res.json().catch(() => undefined));
    if (info === null || info === undefined || typeof info !== 'object' || Array.isArray(info))
        return { features: [], failure: { reason: 'bad-json' } };
    const features = Array.isArray(info.features) ? info.features.filter((f) => typeof f === 'string') : [];
    return typeof info.name === 'string' && info.name ? { features, name: info.name } : { features, failure: { reason: 'no-name' } };
}
/** 只要 features（老的调用方式）。 */
export async function fetchFeatures(mothershipUrl, doFetch = fetch) {
    return (await fetchPublicInfo(mothershipUrl, doFetch)).features;
}
