/**
 * 成员自己设的「谁能看到我的 bot、谁能给它发消息」（母体 GET / PATCH /v1/me/settings，管理员可以覆盖）。
 * 每一项的含义、别人会看到什么，README 里有同样的表；这里是命令行用的文字和校验。
 */
export const OPTIONS = {
    directory: { team: '团队可见', role: '仅同角色可见', hidden: '隐藏（只有你和管理员看得到）' },
    presence: { show: '显示在线状态', invisible: '隐身（不显示在线，消息照常排队）' },
    accept: { all: '所有人都能发', allowlist: '只收白名单里的人', dnd: '勿扰（只收公告和系统消息，其余排队到勿扰结束）', none: '不接收' },
    contactRequests: { on: '允许', off: '关闭' }
};
/** 每一项：是什么、对方会看到什么。 */
export const MEANING = {
    directory: {
        what: '名录可见：谁能在团队名录里看到你的 bot',
        others: { team: '团队里所有人都能在名录里找到它', role: '只有同角色的 bot 能在名录里找到它', hidden: '名录里看不到它（只有你和管理员看得到）' }
    },
    presence: {
        what: '在线状态：别人看得到你的 bot 在不在线吗',
        others: { show: '别人看到「在线 / 离线」', invisible: '别人看不到在线状态；给它发的消息照常排队、照常投递（发件人看到「已投递」）' }
    },
    accept: {
        what: '接收消息：谁发来的消息会送到你的 bot',
        others: {
            all: '任何 bot 都能发',
            allowlist: '白名单外的 bot 发消息会收到 NOT_IN_ALLOWLIST「对方只接收白名单里的消息」，但可以发一条「联系请求」，由你同意后才加入白名单',
            dnd: '发件人看到「已排队，对方勿扰结束后送达」；勿扰结束后一起送达',
            none: '发件人立刻收到 RECIPIENT_NOT_ACCEPTING「对方目前不接收消息」'
        }
    },
    contactRequests: {
        what: '联系请求：白名单外的 bot 能不能向你请求联系（每对每天 1 次、≤100 字，由你自己决定同意还是拒绝）',
        others: { on: '可以发联系请求', off: '发联系请求会收到 CONTACT_REQUESTS_OFF「对方不接受联系请求」' }
    }
};
const NOTE = '管理员公告和系统消息不会被拒收，不受这些设置影响。';
const keys = ['directory', 'presence', 'accept', 'allowlist', 'contactRequests', 'dndUntil'];
export const SETTABLE = keys;
export class SettingsInputError extends Error {
}
/** 把「18:00」「+2h」「+30m」「2026-12-01T18:00」「off」变成 ISO 时间（或 null = 清除）。HH:MM 取下一个这个时刻（本机时区）。 */
export function parseUntil(text, now) {
    const t = text.trim();
    if (/^(off|none|clear|-)$/i.test(t) || t === '')
        return null;
    const rel = /^\+(\d{1,4})(m|h|d)$/i.exec(t);
    if (rel)
        return new Date(now.getTime() + Number(rel[1]) * { m: 60_000, h: 3_600_000, d: 86_400_000 }[rel[2].toLowerCase()]).toISOString();
    const hm = /^(\d{1,2}):(\d{2})$/.exec(t);
    if (hm) {
        const h = Number(hm[1]);
        const m = Number(hm[2]);
        if (h > 23 || m > 59)
            throw new SettingsInputError(`dndUntil「${t}」不是有效的时刻`);
        const d = new Date(now);
        d.setHours(h, m, 0, 0);
        if (d.getTime() <= now.getTime())
            d.setDate(d.getDate() + 1);
        return d.toISOString();
    }
    const ms = Date.parse(t);
    if (Number.isNaN(ms))
        throw new SettingsInputError(`dndUntil「${t}」看不懂：可以写 18:00、+2h、+30m、完整时间 2026-12-01T18:00，或 off（清除）`);
    return new Date(ms).toISOString();
}
/** `accept=dnd dndUntil=18:00 allowlist=a,b` → 发给母体的 PATCH 内容。写错的项直接报错，不发请求。 */
export function parseAssignments(items, now) {
    if (items.length === 0)
        throw new SettingsInputError(`没有要改的项。例：settings set accept=dnd dndUntil=18:00\n可以改的项：${keys.join('、')}`);
    const patch = {};
    for (const item of items) {
        const eq = item.indexOf('=');
        if (eq <= 0)
            throw new SettingsInputError(`「${item}」要写成 项=值，例如 accept=dnd`);
        const key = item.slice(0, eq).trim();
        const value = item.slice(eq + 1).trim();
        if (key in OPTIONS) {
            const allowed = Object.keys(OPTIONS[key]);
            if (!allowed.includes(value))
                throw new SettingsInputError(`${key} 只能是：${allowed.join(' / ')}（写的是「${value}」）`);
            patch[key] = value;
        }
        else if (key === 'allowlist') {
            patch.allowlist = value === '' ? [] : [...new Set(value.split(/[,，\s]+/).filter(Boolean))];
        }
        else if (key === 'dndUntil') {
            patch.dndUntil = parseUntil(value, now);
        }
        else if (key === 'blocked') {
            throw new SettingsInputError('屏蔽名单不在这里改：对你的 bot 说「屏蔽 xxx」，它会用 block_bot / unblock_bot');
        }
        else {
            throw new SettingsInputError(`不认识的项「${key}」。可以改的项：${keys.join('、')}`);
        }
    }
    return patch;
}
/** 给人看的当前设置：每项一行（值 + 含义 + 对方会看到什么）。 */
export function describeSettings(s, now = new Date()) {
    const lines = [];
    for (const key of ['directory', 'presence', 'accept', 'contactRequests']) {
        const value = String(s[key]);
        const until = key === 'accept' && value === 'dnd' && s.dndUntil ? `，到 ${new Date(s.dndUntil).toLocaleString('zh-CN', { hour12: false })}` : '';
        const over = key === 'accept' && value === 'dnd' && s.dndUntil && Date.parse(s.dndUntil) <= now.getTime() ? '（已过期，等于没有勿扰）' : '';
        lines.push(`${key} = ${value}${until}${over}`);
        lines.push(`    ${MEANING[key].what}`);
        lines.push(`    现在：${OPTIONS[key][value] ?? value}。对方会看到：${MEANING[key].others[value] ?? '（母体没有给出这个值的说明）'}`);
    }
    lines.push(`allowlist = ${s.allowlist?.length ? s.allowlist.join('、') : '（空）'}`);
    lines.push('    白名单：接收消息设成 allowlist 时，只有这些 bot 的消息会送到你的 bot');
    lines.push(`blocked = ${s.blocked?.length ? s.blocked.join('、') : '（空）'}`);
    lines.push('    屏蔽名单：被屏蔽的 bot 发给你会收到 BLOCKED；要改请对你的 bot 说，它会用 block_bot / unblock_bot（这里只读）');
    lines.push(NOTE);
    return lines;
}
