// Slug-based JSON feeds, compare pairs and embeddable badges for the Pages API.
// Pure functions; the build writes the files. No network, no paid APIs.
import { mkdirSync, writeFileSync } from 'node:fs';

const BADGE_COL = { CLEAR: '#16a34a', DESK_PASS: '#65a30d', INCOMPLETE: '#ca8a04', FAIL: '#dc2626' };
const SAFE = new Set(['CLEAR', 'DESK_PASS']);

export function slugify(s) {
  return String(s || '')
    .replace(/[\u2000-\u200f\u202a-\u202e\u2028\u2029\ufeff]/g, '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

export function assignSlugs(tokens) {
  const sorted = [...tokens].sort((a, b) => (b.mcap || 0) - (a.mcap || 0) || String(a.id || '').localeCompare(String(b.id || '')));
  const used = new Set();
  const byId = new Map();
  for (const t of sorted) {
    const raw = slugify(t.symbol) || slugify(t.name) || slugify(t.cg);
    const base = raw || 'token';
    const chain = slugify(t.chain);
    const addr = String(t.address || '').replace(/[^a-zA-Z0-9]/g, '').slice(0, 8).toLowerCase();
    const candidates = [
      raw || null,
      chain ? `${base}-${chain}` : `${base}-coin`,
      addr ? `${base}-${chain || 'coin'}-${addr}` : null,
    ].filter(Boolean);
    let slug = candidates.find((s) => !used.has(s));
    if (!slug) {
      const stem = candidates[candidates.length - 1] || base;
      let i = 2;
      while (used.has(`${stem}-${i}`)) i += 1;
      slug = `${stem}-${i}`;
    }
    used.add(slug);
    t.slug = slug;
    byId.set(t.id, slug);
  }
  return byId;
}

export function verdictOf(t) {
  return t.verdict || t.scan?.verdict || null;
}

function withinHours(iso, nowMs, hours) {
  if (!iso) return false;
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return false;
  const age = nowMs - t;
  // Allow a small clock-skew into the future; otherwise must be within the window.
  return age <= hours * 3600 * 1000 && age >= -2 * 3600 * 1000;
}

const slim = (t) => ({
  slug: t.slug,
  id: t.id || null,
  name: t.name || null,
  symbol: t.symbol || null,
  chain: t.chain || null,
  address: t.address || null,
  mcap: t.mcap ?? null,
  verdict: verdictOf(t),
  priceUsd: t.priceUsd ?? null,
  liq: t.liq ?? null,
  holders: t.holders ?? t.gt?.holders?.count ?? null,
  vol24: t.vol24 ?? null,
  ch24h: t.ch24h ?? null,
  createdAt: t.createdAt || null,
  path: t.path || null,
});

// lists that can be built honestly from fields on the ranked rows.
// rugs-24h is omitted: there is a current scan verdict (FAIL) but no rug-at / verdict-changed-at timestamp.
// createdAt is pool/launch time, not when a token was flagged.
export const OMITTED_LISTS = [
  { id: 'rugs-24h', reason: 'No rug-at timestamp exists. verdict=FAIL is the current safety scan, not when a token was rugged. For currently flagged tokens, filter v1/tokens/index.json where verdict is FAIL.' },
];

export function buildLists(ranked, { now } = {}) {
  const nowMs = Date.parse(now || new Date().toISOString());
  const newToday = ranked.filter((t) => withinHours(t.createdAt, nowMs, 24)).sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  const gainers = ranked.filter((t) => t.ch24h != null && Number.isFinite(Number(t.ch24h))).sort((a, b) => b.ch24h - a.ch24h).slice(0, 100);
  const safestSolana = ranked.filter((t) => (t.chain || '').toLowerCase() === 'solana' && SAFE.has(verdictOf(t))).sort((a, b) => (b.mcap || 0) - (a.mcap || 0));
  const top100 = ranked.slice().sort((a, b) => (b.mcap || 0) - (a.mcap || 0) || (a.rank || 0) - (b.rank || 0)).slice(0, 100);
  return {
    'new-today': { id: 'new-today', title: 'New in the last 24 hours', basis: 'createdAt within 24 hours of this build (pool/launch time from DexScreener or GeckoTerminal). Tokens without createdAt are excluded.', count: newToday.length, rows: newToday.map(slim) },
    'gainers-24h': { id: 'gainers-24h', title: 'Top 24h gainers', basis: 'Ranked tokens that have a 24h price-change figure, largest first. Extreme moves can be illiquid or newly launched.', count: gainers.length, rows: gainers.map(slim) },
    'safest-solana': { id: 'safest-solana', title: 'Safest scanned Solana memecoins', basis: 'Solana tokens whose current safety verdict is CLEAR or DESK_PASS, ordered by market cap. Unscanned tokens are excluded.', count: safestSolana.length, rows: safestSolana.map(slim) },
    'top-100': { id: 'top-100', title: 'Top 100 by market cap', basis: 'The 100 largest ranked tokens by market cap.', count: top100.length, rows: top100.map(slim) },
  };
}

export function buildPairs(ranked, { limit = 50 } = {}) {
  const top = ranked.slice().sort((a, b) => (b.mcap || 0) - (a.mcap || 0)).slice(0, 16);
  const pairs = [];
  for (let i = 0; i < top.length && pairs.length < limit; i++) {
    for (let j = i + 1; j < top.length && pairs.length < limit; j++) {
      const a = top[i]; const b = top[j];
      const slug = `${a.slug}-vs-${b.slug}`;
      pairs.push({
        slug,
        a: { slug: a.slug, id: a.id, name: a.name, symbol: a.symbol, chain: a.chain, mcap: a.mcap ?? null, verdict: verdictOf(a) },
        b: { slug: b.slug, id: b.id, name: b.name, symbol: b.symbol, chain: b.chain, mcap: b.mcap ?? null, verdict: verdictOf(b) },
      });
    }
  }
  return { title: 'Top pairs by market cap', basis: 'Combinations of the largest ranked tokens, largest first, 50 pairs.', count: pairs.length, pairs };
}

export function xmlEsc(x) {
  return String(x).replace(/[<>&"]/g, (ch) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[ch]);
}

export function badgeSvg(t) {
  const v = verdictOf(t) || 'UNSCANNED';
  const label = 'Scanned on memecoin.markets';
  const w1 = 8 + label.length * 6.4;
  const w2 = 12 + v.length * 7;
  const w = w1 + w2;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="20" role="img" aria-label="${xmlEsc(label)}: ${xmlEsc(v)}"><title>${xmlEsc((t.symbol || t.name || t.slug || 'token') + ' — ' + label + ': ' + v)}</title><rect width="${w1}" height="20" fill="#1f2937"/><rect x="${w1}" width="${w2}" height="20" fill="${BADGE_COL[v] || '#6b7280'}"/><g fill="#fff" font-family="Verdana,DejaVu Sans,sans-serif" font-size="11"><text x="6" y="14">${xmlEsc(label)}</text><text x="${w1 + 6}" y="14">${xmlEsc(v)}</text></g></svg>`;
}

export function tokenRecord(t, { site }) {
  return {
    slug: t.slug,
    id: t.id || null,
    name: t.name || null,
    symbol: t.symbol || null,
    chain: t.chain || null,
    address: t.address || null,
    cg: t.cg || null,
    image: t.image || null,
    rank: t.rank || null,
    priceUsd: t.priceUsd ?? null,
    mcap: t.mcap ?? null,
    fdv: t.fdv ?? null,
    vol24: t.vol24 ?? null,
    liq: t.liq ?? null,
    ch1h: t.ch1h ?? null,
    ch24h: t.ch24h ?? null,
    ch7d: t.ch7d ?? null,
    createdAt: t.createdAt || null,
    holders: t.holders ?? t.gt?.holders?.count ?? null,
    top10Pct: t.top10Pct ?? t.gt?.holders?.dist?.top_10 ?? null,
    verdict: verdictOf(t),
    sources: t.sources || [],
    path: t.path || null,
    url: site && t.path ? site + t.path : null,
    marketUrl: `https://memecoin.markets/token/${t.slug}`,
    badge: site ? `${site}v1/badge/${t.slug}.svg` : null,
    detail: t.address && t.chain && site ? `${site}v1/token/${t.chain}/${t.address}.json` : null,
  };
}

export function writeFeeds(OUT, { site, write, ranked, now }) {
  assignSlugs(ranked);
  const lists = buildLists(ranked, { now });
  const pairs = buildPairs(ranked, { limit: 50 });
  write('tokens/index.json', {
    count: ranked.length,
    tokens: ranked.map((t) => ({ slug: t.slug, name: t.name, symbol: t.symbol, chain: t.chain || null, mcap: t.mcap ?? null, verdict: verdictOf(t) })),
  });
  for (const t of ranked) write(`tokens/${t.slug}.json`, { token: tokenRecord(t, { site }) });
  write('lists/index.json', {
    lists: Object.values(lists).map((l) => ({ id: l.id, title: l.title, count: l.count, path: `v1/lists/${l.id}.json`, url: `${site}v1/lists/${l.id}.json` })),
    omitted: OMITTED_LISTS,
  });
  for (const [id, data] of Object.entries(lists)) write(`lists/${id}.json`, data);
  write('compare/pairs.json', pairs);
  let badges = 0;
  for (const t of ranked) {
    if (!t.slug || !/^[a-z0-9-]+$/.test(t.slug)) continue;
    mkdirSync(`${OUT}/v1/badge`, { recursive: true });
    writeFileSync(`${OUT}/v1/badge/${t.slug}.svg`, badgeSvg(t));
    badges += 1;
  }
  return { slugs: ranked.length, lists: Object.keys(lists), omitted: OMITTED_LISTS.map((x) => x.id), pairs: pairs.count, badges };
}
