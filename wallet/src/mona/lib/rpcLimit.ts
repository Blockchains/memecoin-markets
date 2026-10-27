import { custom, http, type Transport } from 'viem';

/** Shared request gate: caps concurrent RPC calls. A 429 retries once, then the next endpoint is tried. */
export class Gate {
  active = 0; pauseUntil = 0; private q: (() => void)[] = [];
  constructor(public max = 4) {}
  async acquire() {
    for (;;) {
      const wait = this.pauseUntil - Date.now();
      if (wait > 0) { await new Promise(r => setTimeout(r, Math.min(wait, 1_000))); continue; }
      if (this.active < this.max) { this.active++; return; }
      await new Promise<void>(r => this.q.push(r));
    }
  }
  release() { this.active--; this.q.shift()?.(); }
}

const IMMUTABLE = new Set(['eth_chainId', 'eth_getTransactionByHash', 'eth_getTransactionReceipt']);
const STALE_OK = new Set(['eth_call', 'eth_getBalance', 'eth_getCode', 'eth_blockNumber', 'eth_chainId']);
const STALE_MS = 600_000;

export function is429(e: unknown): boolean {
  for (let x: any = e, i = 0; x && i < 8; x = x.cause, i++) {
    if (x.status === 429 || x.code === 429) return true;
    if (/\b429\b|rate.?limit|too many requests/i.test(String(x.message ?? x.details ?? ''))) return true;
  }
  return false;
}

/**
 * Wraps a transport (e.g. the fallback list) with: a concurrency gate, in-flight dedupe of identical
 * calls, a permanent cache for immutable results (mined tx/receipts), an optional short TTL cache for
 * state reads, and the last good read for two minutes if every endpoint fails. A 429 retries once
 * and does not stall other calls. Never caches null (e.g. a receipt that is still pending).
 */
export function limitedTransport(inner: Transport, gate: Gate, ttlMs = 0): Transport {
  const cache = new Map<string, { t: number; v: unknown }>();
  const inflight = new Map<string, Promise<unknown>>();
  return cfg => {
    const t = inner(cfg);
    return custom({
      async request({ method, params }: { method: string; params?: unknown }) {
        const key = `${method}:${JSON.stringify(params ?? [], (_k, v) => (typeof v === 'bigint' ? v.toString() : v))}`;
        const hit = cache.get(key);
        if (hit && (IMMUTABLE.has(method) || (ttlMs > 0 && Date.now() - hit.t < ttlMs))) return hit.v;
        const f = inflight.get(key); if (f) return f;
        const p = (async () => {
          for (let i = 0; ; i++) {
            try { await gate.acquire(); }
            catch (e) {
              const last = cache.get(key);
              if (last && STALE_OK.has(method) && Date.now() - last.t < STALE_MS) return last.v;
              throw e;
            }
            try {
              const v = await Promise.race([
                t.request({ method, params } as any),
                new Promise((_, reject) => { setTimeout(() => reject(new Error('rpc timeout')), 8_000); }),
              ]);
              if (v != null && (IMMUTABLE.has(method) || STALE_OK.has(method) || (ttlMs > 0 && STALE_OK.has(method)))) cache.set(key, { t: Date.now(), v });
              return v;
            } catch (e) {
              // A 429 must not freeze every other call. One short retry, then the next endpoint is tried.
              if (is429(e) && i < 1) { await new Promise(r => setTimeout(r, 350)); continue; }
              const last = cache.get(key);
              if (last && STALE_OK.has(method) && Date.now() - last.t < STALE_MS) return last.v;
              throw e;
            } finally { gate.release(); }
          }
        })().finally(() => inflight.delete(key));
        inflight.set(key, p);
        return p;
      },
    }, { retryCount: 0 })(cfg);
  };
}

/** First endpoint answers immediately. The next starts only if that one is still silent, so one slow node cannot stall the desk. */
export function hedgedTransport(urls: string[]): Transport {
  const nodes = (urls.length ? urls : ['https://rpc.monad.xyz']).map(u => http(u, { batch: false, retryCount: 0, timeout: 4_000 }));
  return cfg => {
    const live = nodes.map(n => n(cfg));
    return custom({
      async request(args) {
        let settled = false;
        const timers: ReturnType<typeof setTimeout>[] = [];
        const starters = live.map((node, i) => new Promise<unknown>((resolve, reject) => {
          const timer = setTimeout(() => {
            if (settled) return;
            node.request(args as never).then(
              v => { settled = true; for (const x of timers) clearTimeout(x); resolve(v); },
              reject,
            );
          }, i === 0 ? 0 : 700 + (i - 1) * 400);
          timers.push(timer);
        }));
        try { return await Promise.any(starters); }
        catch (e) {
          const inner = (e as AggregateError).errors ?? [e];
          throw inner[0] ?? e;
        } finally {
          settled = true;
          for (const x of timers) clearTimeout(x);
        }
      },
    })(cfg);
  };
}

/** setInterval that skips ticks while the tab is hidden and catches up once when it becomes visible. */
export function everyVisible(fn: () => void, ms: number): () => void {
  let last = Date.now();
  const run = () => { last = Date.now(); fn(); };
  const t = setInterval(() => { if (!document.hidden) run(); }, ms);
  const onVis = () => { if (!document.hidden && Date.now() - last >= ms) run(); };
  document.addEventListener('visibilitychange', onVis);
  return () => { clearInterval(t); document.removeEventListener('visibilitychange', onVis); };
}
