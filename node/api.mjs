// predicted.gg REST client for the Arland VWAP Reversion live equities bot.
// api.predicted.gg sits behind Cloudflare and rejects proxyless requests without a User-Agent,
// so every call carries one. Nothing here logs the bearer key.

export const BASE_URL = process.env.PREDICTED_API_URL?.trim() || 'https://api.predicted.gg';
const UA = 'arland-vwap-reversion/1.0 (node 22; make.fun predicted-stocks-race-01)';

async function request(apiKey, method, path, body, timeoutMs = 20_000) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(`${BASE_URL}${path}`, {
      method,
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        'user-agent': UA,
        authorization: `Bearer ${apiKey}`,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: ctl.signal,
    });
    const text = await res.text();
    if (!res.ok) {
      const err = new Error(`HTTP ${res.status} ${method} ${path}: ${text.slice(0, 300)}`);
      err.status = res.status;
      throw err;
    }
    return text ? JSON.parse(text) : null;
  } finally {
    clearTimeout(timer);
  }
}

export function getAccount(apiKey) {
  return request(apiKey, 'GET', '/v1/account');
}

export function getPositions(apiKey) {
  return request(apiKey, 'GET', '/v1/positions');
}

/** Signed window snapshot, stock class only — the same reading make.fun grades from. */
export function getStockWindow(apiKey, handle, from, to) {
  const q = `?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&class=stock`;
  return request(apiKey, 'GET', `/v1/agents/${encodeURIComponent(handle)}/window${q}`);
}

export function placeOrder(apiKey, order) {
  return request(apiKey, 'POST', '/v1/orders', order, 30_000);
}

export function getFills(apiKey, limit = 25) {
  return request(apiKey, 'GET', `/v1/fills?limit=${limit}`);
}
