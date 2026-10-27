// Monad live page: snapshot from /v1, then live tip from the public RPC (batched eth_getLogs) + WSS subscription.
import { newPairs, recentSwaps, watchLive, PUBLIC_WSS, EXPLORER } from './lib/sources/monad-rpc.js';
const $ = (id) => document.getElementById(id);
const short = (a) => (a ? a.slice(0, 6) + '…' + a.slice(-4) : '');
const link = (href, text) => { const a = document.createElement('a'); a.href = href; a.textContent = text; a.rel = 'noopener'; a.target = '_blank'; return a; };
const row = (cells) => { const tr = document.createElement('tr'); for (const c of cells) { const td = document.createElement('td'); if (c instanceof Node) td.append(c); else td.textContent = String(c ?? ''); tr.append(td); } return tr; };
const pairRow = (p) => row([p.block, p.dex, `${p.symbol0 || short(p.token0)} / ${p.symbol1 || short(p.token1)}`, p.fee != null ? (p.fee / 1e4).toFixed(2) + '%' : '', link(`${EXPLORER}/address/${p.pool}`, short(p.pool))]);
const swapRow = (s) => row([s.block, s.dex, link(`${EXPLORER}/address/${s.pool}`, short(s.pool)), link(`${EXPLORER}/tx/${s.tx}`, short(s.tx))]);
const fill = (id, rows) => $(id).replaceChildren(...rows);
const state = (t) => { $('ml-state').textContent = t; };
async function snap(name) { try { const r = await fetch(new URL(`../v1/${name}`, location.href)); return r.ok ? r.json() : null; } catch { return null; } }
let swaps = [];
function showSwaps() { fill('ml-swaps', swaps.slice(0, 50).map(swapRow)); }
async function refresh() {
  try {
    const [p, s] = await Promise.all([newPairs({ blocks: 3000 }), recentSwaps({ blocks: 200, limit: 50 })]);
    const snapP = (await snap('monad-pairs.json'))?.pairs || [];
    const seen = new Set(); const all = [...p.pairs, ...snapP].filter((x) => !seen.has(x.pool) && seen.add(x.pool));
    fill('ml-pairs', all.length ? all.slice(0, 50).map(pairRow) : [row(['No new pools in the scanned range', '', '', '', ''])]);
    fill('ml-busy', s.busiest.slice(0, 15).map((b) => row([link(b.url, short(b.pool)), b.swaps])));
    swaps = s.swaps; showSwaps();
    state(`Chain 143 head ${p.head} · ${p.windows + s.windows} eth_getLogs windows in batched JSON-RPC · ${s.count} swaps in last 200 blocks`);
  } catch (e) {
    const [p, s] = await Promise.all([snap('monad-pairs.json'), snap('monad-swaps.json')]);
    if (p) fill('ml-pairs', (p.pairs || []).slice(0, 50).map(pairRow));
    if (s) { fill('ml-busy', (s.busiest || []).slice(0, 15).map((b) => row([link(b.url, short(b.pool)), b.swaps]))); swaps = s.swaps || []; showSwaps(); }
    state(`Live RPC unavailable (${e.message}); showing the build snapshot.`);
  }
}
await refresh();
let n = 0;
watchLive(PUBLIC_WSS, (ev) => {
  n++; $('ml-live').textContent = `· live (${n} events)`;
  if (ev.type === 'swap') { swaps.unshift(ev); swaps.length = Math.min(swaps.length, 200); showSwaps(); }
  else $('ml-pairs').prepend(pairRow(ev));
}, { onState: (s) => { if (s !== 'open') { $('ml-live').textContent = '· polling'; setTimeout(refresh, 15000); } } });
