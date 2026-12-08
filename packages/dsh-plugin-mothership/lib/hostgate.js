/** `connection.admit` 读的请求：方法、头、socket、绝对网址（进来的 request.url 只有路径）。 */
export function admissionFacts(request) {
    const host = request.headers.host ?? 'localhost';
    const scheme = request.socket?.encrypted === true ? 'https' : 'http';
    let url;
    try {
        url = new URL(request.url ?? '/', `${scheme}://${host}`).href;
    }
    catch {
        url = `${scheme}://localhost/`;
    }
    return { method: request.method ?? 'GET', headers: request.headers, socket: request.socket, url };
}
/** 从一个 connection 服务得到检查函数；两种都没有就是 undefined。 */
export function gateFromConnection(connection) {
    if (!connection)
        return undefined;
    const reject = connection.requestRejection;
    if (typeof reject === 'function')
        return request => reject.call(connection, request);
    const admit = connection.admit;
    if (typeof admit === 'function') {
        return request => {
            const answer = admit.call(connection, admissionFacts(request));
            return typeof answer?.rejection === 'number' ? answer.rejection : answer === undefined ? 403 : undefined;
        };
    }
    return undefined;
}
/**
 * 接上 DSH 的准入检查。返回 `check(request)`：要拒绝就给状态码，放行给 undefined；`dispose` 在插件停用时调用。
 * connection.admit 要靠 connection.authentication 验登录；cordis 按「读这个服务时所在的上下文」查依赖，
 * 所以要先 inject 声明这两个服务，再从声明后的上下文里读。DSH 没有它们时回调不会触发，退回从本插件的上下文直接读（老版本的 requestRejection 不需要声明）。
 */
export function connectHostGate(ctx) {
    let scoped;
    let scope;
    if (typeof ctx.inject === 'function') {
        try {
            scope = ctx.inject(['connection', 'connection.authentication'], c => {
                scoped = c;
                return () => {
                    if (scoped === c)
                        scoped = undefined;
                };
            });
        }
        catch {
            scope = undefined;
        }
    }
    const check = request => {
        try {
            const source = scoped ?? ctx;
            const connection = typeof source.get === 'function' ? source.get('connection') : undefined;
            const gate = gateFromConnection(connection);
            return gate ? gate(request) : undefined;
        }
        catch {
            return 403;
        }
    };
    check.available = () => {
        try {
            const source = scoped ?? ctx;
            return gateFromConnection(typeof source.get === 'function' ? source.get('connection') : undefined) !== undefined;
        }
        catch {
            return false;
        }
    };
    const dispose = () => {
        scoped = undefined;
        const s = scope;
        if (typeof s?.dispose === 'function') {
            try {
                void Promise.resolve(s.dispose()).catch(() => { });
            }
            catch {
                /* 停用时出错不影响别的 */
            }
        }
    };
    return { check, dispose };
}
