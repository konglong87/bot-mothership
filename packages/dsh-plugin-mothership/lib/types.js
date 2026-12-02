/** 插件里各层共用的类型。接口形状按方案 15.3（插件 ↔ 母舰接口约定）。 */
/** 令牌被吊销（或过期）：绑定要停止，重试没有意义。 */
export class RevokedError extends Error {
    constructor(message = '令牌被母舰拒绝（吊销或已过期）') {
        super(message);
        this.name = 'RevokedError';
    }
}
/** 母舰或 DS Bot 返回了非 2xx。 */
export class HttpFailure extends Error {
    status;
    body;
    retryAfterMs;
    constructor(what, status, body, retryAfterMs) {
        super(`${what} → HTTP ${status}${body && typeof body === 'object' && 'message' in body ? `：${String(body.message)}` : ''}`);
        this.name = 'HttpFailure';
        this.status = status;
        this.body = body;
        this.retryAfterMs = retryAfterMs;
    }
    /** 4xx（除了 408/429）是请求本身有问题，重试不会变好。 */
    get permanent() {
        return this.status >= 400 && this.status < 500 && this.status !== 408 && this.status !== 429;
    }
}
