// Market data: 1-minute bars for the symbols the bot trades.
//
// predicted.gg serves no market quotes, so the price source has to be external (kit AGENT.md step 4).
// The default is the Yahoo Finance chart endpoint: it returns 1-minute OHLCV for the current session
// with no key, and its `meta` block carries the last trade plus the previous close, which is all the
// reversion model needs. Bars lag the tape by roughly a minute, which is inside the strategy's
// 30-90 minute holding horizon.
//
// Every fetch is bounded by a timeout and retried twice; a feed outage makes the bot hold its current
// position rather than trade blind.

const UA = 'arland-vwap-reversion/1.0 (node 22; market data; make.fun predicted-stocks-race-01)';
const DEFAULT_TEMPLATE = 'https://query1.finance.yahoo.com/v8/finance/chart/{symbol}?interval=1m&range=1d';
const TEMPLATE = process.env.PRICE_FEED_URL?.trim() || DEFAULT_TEMPLATE;

function url(symbol) {
  return TEMPLATE.includes('{symbol}')
    ? TEMPLATE.replaceAll('{symbol}', encodeURIComponent(symbol))
    : `${TEMPLATE}${TEMPLATE.includes('?') ? '&' : '?'}symbol=${encodeURIComponent(symbol)}`;
}

async function fetchJson(target, timeoutMs = 15_000) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(target, { headers: { accept: 'application/json', 'user-agent': UA }, signal: ctl.signal });
    if (!res.ok) throw new Error(`feed HTTP ${res.status} for ${target.slice(0, 90)}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Latest 1-minute bars for one symbol.
 * @returns {{symbol: string, bars: {t: number, close: number, volume: number}[], last: number, previousClose: number|null}}
 */
export async function getBars(symbol) {
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const body = await fetchJson(url(symbol));
      const result = body?.chart?.result?.[0];
      if (!result) throw new Error(`feed returned no chart for ${symbol}`);
      const stamps = result.timestamp ?? [];
      const quote = result.indicators?.quote?.[0] ?? {};
      const closes = quote.close ?? [];
      const volumes = quote.volume ?? [];
      const bars = [];
      for (let i = 0; i < stamps.length; i += 1) {
        const close = closes[i];
        if (typeof close !== 'number' || !Number.isFinite(close) || close <= 0) continue;
        bars.push({ t: stamps[i], close, volume: Number(volumes[i] ?? 0) });
      }
      if (bars.length === 0) throw new Error(`feed returned no usable bars for ${symbol}`);
      const meta = result.meta ?? {};
      const last = Number(meta.regularMarketPrice ?? bars[bars.length - 1].close);
      const previousClose = Number.isFinite(meta.chartPreviousClose) ? Number(meta.chartPreviousClose) : null;
      return { symbol, bars, last, previousClose };
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
    }
  }
  throw lastErr;
}
