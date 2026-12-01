import { newInstance } from "./store.js";
/**
 * 设备码登录：插件打印一个短码，管理员在母体命令行批准（device approve <短码> --bot … --owner … --role …），
 * 插件轮询拿到令牌。令牌只返回这一次，直接写进插件的凭据文件（0600）——不经过人的手，也不打印。
 */
export class LoginError extends Error {
    reason;
    constructor(reason, message) {
        super(message);
        this.name = 'LoginError';
        this.reason = reason;
    }
}
export async function deviceLogin(o) {
    const now = o.now ?? Date.now;
    const sleep = o.sleep ?? ((ms) => new Promise(resolve => setTimeout(resolve, ms)));
    const start = await o.mothership.deviceStart({ client: o.client, localBotId: o.remoteLocalId ?? o.localBotId, displayName: o.displayName, ...(o.wantBotId ? { wantBotId: o.wantBotId } : {}), ...(o.description ? { description: o.description } : {}), ...(o.profile ? { profile: o.profile } : {}) });
    o.print(`登录码：${start.userCode}（${Math.round(start.expiresIn / 60)} 分钟内有效）`);
    o.print('请让母体管理员在母体所在的机器上批准：');
    o.print(`  device approve ${start.userCode} --bot ${o.wantBotId ?? '<母体 bot id>'} --owner <主人> --role <角色>`);
    o.print('等待批准……（Ctrl-C 取消）');
    const deadline = now() + start.expiresIn * 1000 + 5000;
    for (;;) {
        if (o.signal?.aborted)
            throw new LoginError('aborted', '已取消');
        if (now() > deadline)
            throw new LoginError('expired', '登录码已过期，重新运行 login 拿一个新的');
        await sleep(Math.max(start.interval, 1) * 1000);
        const r = await o.mothership.deviceToken(start.deviceCode);
        if (r.kind === 'pending')
            continue;
        if (r.kind === 'rate-limited') {
            await sleep(Math.max(r.retryAfterMs ?? 0, start.interval * 2000)); // 被限速：多等一会儿再轮询，不要越催越被限
            continue;
        }
        if (r.kind === 'denied')
            throw new LoginError('denied', '管理员拒绝了这次登录');
        if (r.kind === 'expired')
            throw new LoginError('expired', '登录码已过期，或者令牌已经被领走过（令牌只返回一次，领走后没存好就只能重来）：重新运行 login 拿一个新的');
        const issuedAt = new Date(now()).toISOString();
        const cred = {
            version: 1,
            localBotId: o.localBotId,
            motherBotId: r.botId,
            owner: r.owner,
            role: r.role,
            trust: r.trust,
            mothershipUrl: o.mothership.url,
            token: r.token,
            issuedAt,
            expiresAt: r.expiresAt,
            instance: newInstance(),
            instancePid: 0
        };
        o.store.saveCredentials(cred);
        return cred;
    }
}
