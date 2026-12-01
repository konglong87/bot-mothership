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

export function apply(ctx, config = {}) {
  const body = JSON.stringify({ adminUrl: parseAdminUrl(config && config.adminUrl), embed: !!(config && config.embed) });
  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: CONFIG_ROUTE,
        handler(req, res) {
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
}
