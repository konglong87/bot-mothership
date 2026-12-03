/**
 * Host half. The panel is drawn by the browser half (client.js), but DSH does not hand a plugin row's `config`
 * to its browser half, so the Host publishes the two settings (`adminUrl`, `embed`) on one small read-only route
 * that the panel fetches. Nothing secret is in it (an address and a flag).
 */
export const CONFIG_ROUTE = '/plugins-config/mothership-admin.json';
export const inject = ['webServer'];

/** Normalised http(s) URL without credentials, or null. */
export function parseAdminUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  let url;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username || url.password) return null;
  return url.toString();
}

/**
 * DSH's own request check (Host Connection service): Host/Origin fence plus the browser login.
 *   DSH 0.2.1 / 0.2.2: connection.requestRejection(request) -> 403 / 401 / undefined (admitted)
 *   DSH 0.2.3+:       connection.admit(facts)               -> { rejection: status } | { peer }
 * The route asks it when the host has it. A check that throws counts as a rejection (403). A host without
 * the service (headless profile, older DSH) leaves only the route's own method check.
 */
export function admissionFacts(request) {
  const host = (request.headers && request.headers.host) || 'localhost';
  const scheme = request.socket && request.socket.encrypted === true ? 'https' : 'http';
  let url;
  try {
    url = new URL(request.url || '/', `${scheme}://${host}`).href;
  } catch {
    url = `${scheme}://localhost/`;
  }
  return { method: request.method || 'GET', headers: request.headers, socket: request.socket, url };
}

export function gateFromConnection(connection) {
  if (!connection) return undefined;
  if (typeof connection.requestRejection === 'function') return (request) => connection.requestRejection(request);
  if (typeof connection.admit === 'function') {
    return (request) => {
      const answer = connection.admit(admissionFacts(request));
      return typeof (answer && answer.rejection) === 'number' ? answer.rejection : answer === undefined ? 403 : undefined;
    };
  }
  return undefined;
}

/** connection.admit verifies the login through connection.authentication, and cordis resolves a service through the context it is read from, so declare both and read from that context. */
export function connectHostGate(ctx) {
  let scoped;
  let scope;
  if (typeof ctx.inject === 'function') {
    try {
      scope = ctx.inject(['connection', 'connection.authentication'], (c) => {
        scoped = c;
        return () => {
          if (scoped === c) scoped = undefined;
        };
      });
    } catch {
      scope = undefined;
    }
  }
  const check = (request) => {
    try {
      const source = scoped || ctx;
      const connection = typeof source.get === 'function' ? source.get('connection') : undefined;
      const gate = gateFromConnection(connection);
      return gate ? gate(request) : undefined;
    } catch {
      return 403;
    }
  };
  const dispose = () => {
    scoped = undefined;
    if (scope && typeof scope.dispose === 'function') {
      try {
        void Promise.resolve(scope.dispose()).catch(() => {});
      } catch {
        /* a failure while stopping changes nothing */
      }
    }
  };
  return { check, dispose };
}

export function apply(ctx, config = {}) {
  const gate = connectHostGate(ctx);
  const body = JSON.stringify({ adminUrl: parseAdminUrl(config && config.adminUrl), embed: !!(config && config.embed) });
  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: CONFIG_ROUTE,
        handler(req, res) {
          const rejection = gate.check(req);
          if (rejection !== undefined) {
            res.writeHead(rejection, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
            res.end(JSON.stringify({ ok: false }));
            return;
          }
          if (req.method !== 'GET' && req.method !== 'HEAD') {
            res.writeHead(405, { allow: 'GET, HEAD' });
            res.end();
            return;
          }
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
          res.end(req.method === 'HEAD' ? undefined : body);
        },
      }),
    'mothership-admin: config route',
  );
  ctx.effect(() => gate.dispose, 'mothership-admin: host gate');
}
