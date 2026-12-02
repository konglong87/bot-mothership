import { MothershipClient } from "./mothership.js";
export function createApprovalWatcher(o) {
    const now = o.now ?? Date.now;
    const minMs = o.minIntervalMs ?? 3000;
    const maxBackoff = o.maxBackoffMs ?? 60_000;
    const abort = new AbortController();
    let loop;
    let wake;
    let stopped = false;
    const sleep = (ms) => new Promise(resolve => {
        const timer = setTimeout(done, ms);
        timer.unref?.();
        function done() {
            clearTimeout(timer);
            wake = undefined;
            abort.signal.removeEventListener('abort', done);
            resolve();
        }
        wake = done;
        abort.signal.addEventListener('abort', done, { once: true });
    });
    async function run() {
        let failures = 0;
        for (;;) {
            if (stopped)
                return;
            const a = o.store.loadApproval();
            if (!a || a.status !== 'waiting')
                return; // 没有单子 / 已有结果：等页面处理，下次 kick 再说
            if (now() >= a.expiresAt) {
                o.store.saveApproval({ ...a, status: 'expired' });
                o.log({ ev: 'approval.expired', kind: a.kind });
                return;
            }
            const client = new MothershipClient({ url: a.mothershipUrl, ...(o.fetch ? { fetch: o.fetch } : {}) });
            let wait = Math.max(a.interval * 1000, minMs);
            try {
                const r = await client.deviceToken(a.deviceCode);
                failures = 0;
                if (r.kind === 'approved') {
                    const { kind: _kind, ...issued } = r;
                    o.log({ ev: 'approval.approved', kind: a.kind });
                    o.complete(a, issued);
                    return;
                }
                if (r.kind === 'denied') {
                    o.store.saveApproval({ ...a, status: 'denied', ...(r.reason ? { reason: r.reason } : {}) });
                    o.log({ ev: 'approval.denied', kind: a.kind });
                    return;
                }
                if (r.kind === 'expired') {
                    o.store.saveApproval({ ...a, status: r.delivered ? 'delivered' : 'expired' });
                    o.log({ ev: r.delivered ? 'approval.already-delivered' : 'approval.expired', kind: a.kind, by: 'server' });
                    return;
                }
                if (r.kind === 'rate-limited')
                    wait = Math.max(wait * 2, r.retryAfterMs ?? 0);
            }
            catch (error) {
                failures += 1;
                wait = Math.min(wait * 2 ** Math.min(failures, 6), maxBackoff);
                if (failures === 1)
                    o.log({ ev: 'approval.poll-failed', error: error.message });
            }
            await sleep(Math.min(wait, Math.max(a.expiresAt - now(), 50)));
        }
    }
    const kick = () => {
        if (stopped)
            return;
        if (loop) {
            wake?.(); // 正在睡：叫醒它重新看单子
            return;
        }
        loop = run()
            .catch(error => o.log({ ev: 'approval.failed', error: error.message }))
            .finally(() => {
            loop = undefined;
            if (!stopped && o.store.loadApproval()?.status === 'waiting' && !abort.signal.aborted) {
                // 跑的时候又来了新单子（先被清掉再提交的）：接着跑
                queueMicrotask(kick);
            }
        });
    };
    return {
        kick,
        stop: async () => {
            stopped = true;
            abort.abort();
            await loop;
        }
    };
}
