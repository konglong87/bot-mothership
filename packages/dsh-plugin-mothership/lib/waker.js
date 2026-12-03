import { HttpFailure } from "./types.js";
import { bareId, broadcastText, clean, noticeText, oneLine, taskTitle, taskWakeText } from "./texts.js";
export { adminText, broadcastText, noticeText, proposalApprovedText, proposalRejectedText, taskWakeText } from "./texts.js";
const TASK_KINDS = new Set(['ask', 'handoff']);
const BROADCAST = 'broadcast';
export function startWaker(opts) {
    const log = opts.log ?? (() => { });
    const now = opts.now ?? Date.now;
    const retries = opts.retries ?? 3;
    const retryBase = opts.retryBaseMs ?? 1000;
    const pending = new Map();
    /** 本机自己的通知（id → 文字）和已经放过的 id。 */
    const locals = new Map();
    const localDone = new Set();
    /** 正在唤醒中的消息 id：门铃重发在唤醒还没结束时不叠加。 */
    const inflight = new Set();
    /** 每条消息：成功唤醒了几次（n）、上次的时刻（at）、试过几次（tries，失败的也算；幂等键用它，「再唤醒一次」不会被 DS Bot 当成重复请求吞掉；同一次唤醒内部的重试仍用同一个键）。 */
    const woken = new Map();
    const windowStarts = [];
    /** 公告：自己的队列和计数（1 = 放过一次，2 = 也提醒过了）。不进 pending、不占通知次数和每分钟名额。 */
    const bpending = new Map();
    const binflight = new Set();
    const bshown = new Map();
    let bloop;
    const abort = new AbortController();
    let loop;
    let stopped = false;
    let paused = false;
    /** 最近的唤醒结果（时间、是否成功），只留一小时。 */
    const results = [];
    const record = (ok) => {
        results.push({ at: now(), ok });
        while (results.length > 0 && results[0].at < now() - 3_600_000)
            results.shift();
    };
    const sleep = (ms) => new Promise(resolve => {
        if (stopped)
            return resolve();
        const onAbort = () => {
            clearTimeout(timer);
            resolve();
        };
        const timer = setTimeout(() => {
            abort.signal.removeEventListener('abort', onAbort);
            resolve();
        }, ms);
        abort.signal.addEventListener('abort', onAbort, { once: true });
    });
    /** 限速：滑动 60 秒窗口。满了就等到最早的一次滑出去。 */
    async function acquireSlot() {
        for (;;) {
            const windowMs = opts.windowMs ?? 60_000;
            const cutoff = now() - windowMs;
            while (windowStarts.length > 0 && windowStarts[0] <= cutoff)
                windowStarts.shift();
            if (windowStarts.length < opts.maxPerMinute || stopped)
                break;
            const wait = windowStarts[0] + windowMs - now();
            log({ ev: 'wake.rate-limited', waitMs: wait, queued: pending.size });
            await sleep(Math.max(wait, 50));
        }
        windowStarts.push(now());
    }
    /** 通过 DS Bot 本机 API 发一条（task 或 chat）：重试、429 退避、4xx 不重试。返回是否发出去了。 */
    async function deliver(mode, text, key, title, fields) {
        try {
            return await deliverOnce(mode, text, key, title, fields);
        }
        finally {
            if (!stopped)
                opts.onActivity?.();
        }
    }
    /** DS Bot 退役了独立任务（0.4.5：mode=task → 410 bot/unsupported）：知道了就不再试，ask / handoff 改放进对话（mode=chat，同一段文字）。 */
    let taskRetired = false;
    const taskRetiredBy = (e) => e instanceof HttpFailure && e.status === 410 && e.body?.code === 'bot/unsupported';
    async function deliverOnce(want, text, wantKey, wantTitle, fields) {
        for (let attempt = 1; attempt <= retries && !stopped; attempt += 1) {
            const t0 = now();
            let delay = retryBase * attempt;
            let mode = want === 'task' && taskRetired ? 'chat' : want;
            try {
                const botId = await opts.resolveLocalBot();
                const send = (m) => opts.dsBot.send(botId, { text, mode: m, ...(m === 'task' && wantTitle ? { title: wantTitle } : {}), ...(m === 'task' && opts.waitSeconds > 0 ? { waitSeconds: opts.waitSeconds } : {}) }, m === want ? wantKey : `${wantKey}-chat`);
                let sent;
                try {
                    sent = await send(mode);
                }
                catch (error) {
                    if (mode !== 'task' || !taskRetiredBy(error))
                        throw error;
                    taskRetired = true;
                    log({ ev: 'wake.task-retired', hint: 'DS Bot 已不支持 mode=task（0.4.5 起），ask / handoff 改放进对话' });
                    mode = 'chat';
                    sent = await send(mode);
                }
                const { run, http } = sent;
                opts.onRun?.(run, mode);
                log({ ev: 'wake', mode, ok: true, http, attempt, ...fields, runId: run.runId, status: run.status, ms: now() - t0 });
                record(true);
                return true;
            }
            catch (error) {
                if (stopped)
                    return false;
                const failure = error instanceof HttpFailure ? error : undefined;
                log({ ev: 'wake', mode, ok: false, attempt, http: failure?.status, error: error.message, ms: now() - t0 });
                if (failure?.permanent)
                    break; // 请求本身不对（例如令牌权限不够、幂等键冲突），用同一个请求重试没有用；消息没确认，母舰会重发门铃，下一轮换新的幂等键
                if (failure?.retryAfterMs)
                    delay = Math.max(delay, failure.retryAfterMs);
            }
            await sleep(delay);
        }
        if (!stopped)
            record(false);
        return false;
    }
    /** 文字里的发件人名：名录里的显示名（清洗、截断），取不到就用 id。 */
    async function textEnv(bells) {
        const names = new Map();
        if (opts.nameOf) {
            await Promise.all([...new Set(bells.map(b => b.from))].map(async (from) => {
                try {
                    const n = oneLine(await opts.nameOf(bareId(from)), 30);
                    if (n)
                        names.set(from, n);
                }
                catch {
                    // 取不到名字不影响投递
                }
            }));
        }
        let brand;
        try {
            brand = await opts.brand?.();
        }
        catch {
            // 取不到品牌不影响投递：用默认文字
        }
        return { capability: opts.capability, name: from => names.get(from) ?? clean(bareId(from)), ...(brand ? { brand } : {}) };
    }
    /** 去掉母舰说「不用再提醒」的（已确认、正被领取处理、已死信 / 过期 / 撤回）。查不到就原样返回。 */
    async function onlyOpen(batch) {
        if (!opts.stillOpen || batch.length === 0)
            return batch;
        let open;
        try {
            open = await opts.stillOpen(batch.map(b => b.id));
        }
        catch (error) {
            log({ ev: 'status.failed', error: error.message });
        }
        if (!open)
            return batch;
        const skipped = batch.filter(b => !open.has(b.id));
        if (skipped.length > 0)
            log({ ev: 'wake.skipped', why: 'already-handled', messages: skipped.map(b => b.id), kinds: skipped.map(b => b.kind) });
        return batch.filter(b => open.has(b.id));
    }
    async function wakeBatch(mode, batch) {
        const round = Math.max(...batch.map(b => {
            const w = woken.get(b.id) ?? { n: 0, at: 0, tries: 0 };
            woken.set(b.id, { ...w, tries: w.tries + 1 });
            return w.tries + 1;
        }));
        const key = `mothership-${mode === 'task' ? 'wake' : 'note'}-${opts.motherBotId}-${batch[batch.length - 1].id}-${round}`;
        const env = await textEnv(batch);
        const text = mode === 'task' ? taskWakeText(env, batch) : noticeText(env, batch);
        const title = mode === 'task' ? taskTitle(env, batch) : undefined;
        if (await deliver(mode, text, key, title, { messages: batch.map(b => b.id), kinds: batch.map(b => b.kind) })) {
            for (const b of batch)
                woken.set(b.id, { ...woken.get(b.id), n: woken.get(b.id).n + 1, at: now() });
            return;
        }
        // 唤醒失败也没关系：消息还在收件箱里没确认，母舰会重发门铃（至少一次投递）；失败的不算「放过了」
        log({ ev: 'wake.gave-up', mode, messages: batch.map(b => b.id) });
    }
    /** 本机通知：一次放进对话里（多条合在一起）。放不进去就算了，只记日志——这不是母舰消息，没有人会重发。 */
    async function sayLocal(items) {
        const ids = items.map(([id]) => id);
        for (const id of ids)
            localDone.add(id);
        const key = `mothership-local-${opts.motherBotId}-${ids[ids.length - 1]}`;
        if (!(await deliver('chat', items.map(([, text]) => text).join('\n\n'), key, undefined, { local: ids })))
            log({ ev: 'wake.gave-up', mode: 'chat', local: ids });
    }
    function take(kindIsTask) {
        const batch = [...pending.values()].filter(b => TASK_KINDS.has(b.kind) === kindIsTask);
        for (const b of batch)
            pending.delete(b.id);
        return batch;
    }
    function kick() {
        if (loop || stopped)
            return;
        loop = (async () => {
            await sleep(opts.coalesceMs); // 攒一小会儿：一次唤醒处理这一批，不要每条消息唤醒一次（每次唤醒都是一个新会话，要花模型调用）
            while ((pending.size > 0 || locals.size > 0) && !stopped) {
                await acquireSlot();
                if (stopped)
                    break;
                // 先处理要动手的（ask / handoff），再处理通知。限速等待期间到的新消息也并进这一批
                let mode = 'task';
                let batch = take(true);
                if (batch.length === 0) {
                    mode = 'chat';
                    batch = take(false);
                }
                if (batch.length === 0 && locals.size > 0) {
                    const items = [...locals.entries()];
                    locals.clear();
                    await sayLocal(items);
                    continue;
                }
                if (batch.length === 0) {
                    windowStarts.pop(); // 没有要处理的，把占的名额还回去
                    break;
                }
                for (const b of batch)
                    inflight.add(b.id);
                try {
                    const open = await onlyOpen(batch);
                    if (open.length === 0)
                        windowStarts.pop(); // 都已经处理过了，没有发出去，把占的名额还回去
                    else
                        await wakeBatch(mode, open);
                }
                finally {
                    for (const b of batch)
                        inflight.delete(b.id);
                }
            }
        })().finally(() => {
            loop = undefined;
            if ((pending.size > 0 || locals.size > 0) && !stopped)
                kick();
        });
    }
    /** 公告的队列：不限速、不占通知名额，攒一小会儿合并成一次；放进去才记「放过了」（放不进去母舰会重发门铃）。 */
    function kickBroadcast() {
        if (bloop || stopped)
            return;
        bloop = (async () => {
            await sleep(opts.coalesceMs);
            while (bpending.size > 0 && !stopped) {
                const queued = [...bpending.values()];
                bpending.clear();
                for (const b of queued)
                    binflight.add(b.id);
                const batch = await onlyOpen(queued);
                try {
                    if (batch.length === 0)
                        continue;
                    // 新公告和提醒分开发：同一批里两种都有时先发新的，提醒留给下一轮
                    const fresh = batch.filter(b => !bshown.has(b.id));
                    const send = fresh.length > 0 ? fresh : batch;
                    for (const b of batch)
                        if (!send.includes(b))
                            bpending.set(b.id, b);
                    const round = Math.max(...send.map(b => (bshown.get(b.id)?.n ?? 0) + 1));
                    const env = await textEnv(send);
                    const ids = send.map(b => b.id);
                    const ok = await deliver('chat', broadcastText(env, send, { reminder: fresh.length === 0 }), `mothership-bcast-${opts.motherBotId}-${ids[ids.length - 1]}-${round}`, undefined, { broadcast: ids, round });
                    if (ok)
                        for (const b of send)
                            bshown.set(b.id, { n: round, at: now() });
                    else
                        log({ ev: 'wake.gave-up', mode: 'chat', broadcast: ids });
                }
                finally {
                    for (const b of queued)
                        binflight.delete(b.id);
                }
            }
        })().finally(() => {
            bloop = undefined;
            if (bpending.size > 0 && !stopped)
                kickBroadcast();
        });
    }
    function onBroadcast(bell) {
        if (opts.broadcast === 'off') {
            log({ ev: 'bell.ignored', id: bell.id, kind: bell.kind, why: 'broadcast=off' });
            return;
        }
        if (bpending.has(bell.id) || binflight.has(bell.id))
            return;
        const seen = bshown.get(bell.id);
        if (seen) {
            // 母舰重发门铃 = bot 还没确认。要求确认的再提醒一次（只一次），其余的放过一次就够了
            if (bell.requireAck !== true || seen.n >= 2) {
                log({ ev: 'bell.exhausted', id: bell.id, kind: bell.kind, wakes: seen.n });
                return;
            }
            if (now() - seen.at < opts.rewakeCooldownMs) {
                log({ ev: 'bell.cooldown', id: bell.id, kind: bell.kind, sinceLastWakeMs: now() - seen.at });
                return;
            }
        }
        bpending.set(bell.id, bell);
        log({ ev: 'bell', id: bell.id, kind: bell.kind, from: bell.from, pushLagMs: now() - Date.parse(bell.createdAt) });
        while (bshown.size > 500)
            bshown.delete(bshown.keys().next().value);
        kickBroadcast();
    }
    function onBell(bell) {
        if (stopped)
            return;
        if (paused) {
            log({ ev: 'bell.ignored', id: bell.id, kind: bell.kind, why: 'paused' });
            return;
        }
        if (bell.kind === BROADCAST)
            return onBroadcast(bell);
        if (pending.has(bell.id) || inflight.has(bell.id))
            return; // 重连补推、门铃重发都可能重复
        const isTask = TASK_KINDS.has(bell.kind);
        if (!isTask && opts.notice === 'off' && bell.kind !== 'contact_request') { // 联系请求要主人拍板，不受「不放通知」影响
            log({ ev: 'bell.ignored', id: bell.id, kind: bell.kind, why: 'notice=off' });
            return;
        }
        const w = woken.get(bell.id);
        if (w && w.n >= (isTask ? opts.maxWakesPerMessage : opts.maxNoticeWakesPerMessage)) {
            log({ ev: 'bell.exhausted', id: bell.id, kind: bell.kind, wakes: w.n });
            return;
        }
        if (w && now() - w.at < opts.rewakeCooldownMs) {
            log({ ev: 'bell.cooldown', id: bell.id, kind: bell.kind, sinceLastWakeMs: now() - w.at });
            return;
        }
        pending.set(bell.id, bell);
        log({ ev: 'bell', id: bell.id, kind: bell.kind, from: bell.from, pushLagMs: now() - Date.parse(bell.createdAt) });
        while (woken.size > 2000)
            woken.delete(woken.keys().next().value); // 最老的先扔
        kick();
    }
    function notifyLocal(id, text) {
        if (stopped || locals.has(id) || localDone.has(id))
            return;
        if (opts.notice === 'off') {
            log({ ev: 'local.ignored', id, why: 'notice=off' });
            return;
        }
        locals.set(id, text);
        while (localDone.size > 500)
            localDone.delete(localDone.values().next().value);
        kick();
    }
    function setPaused(value) {
        if (paused === value)
            return;
        paused = value;
        if (value) {
            // 排队还没唤醒的不要了；母舰那边没领取，恢复后会重新响铃
            pending.clear();
            bpending.clear();
        }
        log({ ev: value ? 'paused' : 'resumed' });
    }
    return {
        onBell,
        notifyLocal,
        setPaused,
        recent: () => {
            const cutoff = now() - 3_600_000;
            const r = results.filter(x => x.at >= cutoff);
            return { wakeups1h: r.filter(x => x.ok).length, failures1h: r.filter(x => !x.ok).length };
        },
        stop: async () => {
            stopped = true;
            abort.abort();
            await loop?.catch(() => { });
            await bloop?.catch(() => { });
        },
        idle: async () => {
            while (loop || bloop || pending.size > 0 || locals.size > 0 || bpending.size > 0)
                await (loop ?? bloop ?? new Promise(resolve => setTimeout(resolve, 10)));
        }
    };
}
