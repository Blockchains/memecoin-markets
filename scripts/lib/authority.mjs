// Authority-grade outputs derived only from already-collected ranking and scan data.
// No extra per-token network calls. Missing figures stay null. Every check names its source.
import { mkdirSync, writeFileSync, copyFileSync, existsSync } from 'node:fs';
import { POLICY } from '../../src/scan.js';
import { MEME_CATEGORIES } from '../../src/sources/coingecko.js';

export const SOURCE_URLS = {
  'solana-rpc': 'https://solana.com/docs/rpc/http/getaccountinfo',
  dexscreener: 'https://docs.dexscreener.com/api/reference',
  rugcheck: 'https://api.rugcheck.xyz/swagger/index.html',
  goplus: 'https://docs.gopluslabs.io',
  jupiter: 'https://dev.jup.ag/docs',
  'honeypot.is': 'https://honeypot.is',
  honeysim: 'https://github.com/Blockchains/memecoin-markets/blob/main/src/sources/honeysim.js',
  'honeysim (eth_call)': 'https://github.com/Blockchains/memecoin-markets/blob/main/src/sources/honeysim.js',
  geckoterminal: 'https://www.geckoterminal.com/dex-api',
  coingecko: 'https://docs.coingecko.com/reference/coins-markets',
};

export const CHECK_CATALOG = [
  { id: 'mint_authority', label: 'Mint authority revoked', hard: true, weight: 15, applies: 'solana', source: 'solana-rpc', rule: 'pass if mint authority is none; fail if set; unknown if it could not be read.' },
  { id: 'freeze_authority', label: 'Freeze authority revoked', hard: true, weight: 15, applies: 'solana', source: 'solana-rpc', rule: 'pass if freeze authority is none; fail if set; unknown if unread.' },
  { id: 'permanent_delegate', label: 'No permanent delegate (Token-2022)', hard: true, weight: 15, applies: 'solana', source: 'solana-rpc', rule: 'pass if none; fail if a permanent delegate is set (can move or burn any balance).' },
  { id: 'transferable', label: 'Transferable / not frozen by default', hard: true, weight: 10, applies: 'solana', source: 'solana-rpc', rule: 'fail if non-transferable or default account state is frozen.' },
  { id: 'transfer_fee', label: 'Transfer fee', hard: true, weight: 8, applies: 'solana', source: 'solana-rpc', rule: `fail if fee > ${POLICY.maxTaxPct}%; warn if fee > 0; pass if 0%.` },
  { id: 'transfer_hook', label: 'No transfer hook', hard: false, weight: 4, applies: 'solana', source: 'solana-rpc', rule: 'warn if a transfer-hook program is set; pass if none. Soft: does not flip the verdict alone.' },
  { id: 'sell_route', label: `Sell route for $${POLICY.probeUsd} back to SOL`, hard: true, weight: 12, applies: 'solana', source: 'jupiter', rule: `fail if no route; warn if price impact > ${POLICY.warnPriceImpactPct}%; pass otherwise; unknown if unquoted.` },
  { id: 'honeypot', label: 'Not a honeypot (buy+sell simulated)', hard: true, weight: 12, applies: 'evm', source: 'honeypot.is', rule: 'fail if honeypot.is or GoPlus flags a honeypot; pass if a sell is simulated ok; unknown if neither source answered.' },
  { id: 'onchain_sim', label: 'On-chain buy→sell simulation', hard: false, weight: 6, applies: 'evm', source: 'honeysim', rule: `pass if simulated sell works and tax ≤ ${POLICY.maxTaxPct}%; fail if simulated honeypot or tax above the cap; warn if the call reverts (may mean no v2 pair). Soft.` },
  { id: 'tax', label: `Buy/sell tax ≤ ${POLICY.maxTaxPct}%`, hard: true, weight: 8, applies: 'evm', source: 'honeypot.is', rule: `fail if max(buy,sell) tax > ${POLICY.maxTaxPct}%; warn if > ${POLICY.warnTaxPct}%; unknown if unmeasured.` },
  { id: 'owner_powers', label: 'No hidden owner / ownership takeback', hard: true, weight: 10, applies: 'evm', source: 'goplus', rule: 'fail if hidden owner or take-back-ownership is present; pass if neither.' },
  { id: 'verified', label: 'Source verified', hard: true, weight: 6, applies: 'evm', source: 'goplus', rule: 'fail if openSource is false; pass if verified; unknown if unreported.' },
  { id: 'mintable', label: 'Not mintable', hard: false, weight: 6, applies: 'evm', source: 'goplus', rule: 'fail if mintable and ownership not renounced; warn if mintable but renounced; pass if not mintable. Soft.' },
  { id: 'owner', label: 'Ownership renounced', hard: false, weight: 3, applies: 'evm', source: 'goplus', rule: 'pass if owner is unset or a burn address; warn otherwise. Soft.' },
  { id: 'controls', label: 'No blacklist / pause / tax switch', hard: false, weight: 4, applies: 'evm', source: 'goplus', rule: 'warn if blacklist, pausable transfers or a tax switch is present. Soft.' },
  { id: 'liquidity', label: `Pool liquidity ≥ $${POLICY.deskLiquidityUsd} (desk bar)`, hard: true, weight: 10, applies: 'all', source: 'dexscreener', rule: `fail if liquidity < $${POLICY.deskLiquidityUsd}; warn if < $${POLICY.warnLiquidityUsd}; unknown if unmeasured.` },
  { id: 'top10', label: `Top-10 holders ≤ ${POLICY.maxTop10Pct}%`, hard: true, weight: 8, applies: 'all', source: 'goplus', rule: `fail if top-10 share > ${POLICY.maxTop10Pct}%; warn if > ${POLICY.warnTop10Pct}%; unknown if unmeasured.` },
  { id: 'rugcheck', label: 'RugCheck risks', hard: false, weight: 4, applies: 'solana', source: 'rugcheck', rule: 'fail if a danger-level risk is present; warn if any other risk; pass if none; unknown if RugCheck did not answer. Soft: danger rows stay visible but do not flip the verdict alone.' },
  { id: 'lp_locked', label: 'LP locked/burned', hard: false, weight: 4, applies: 'all', source: 'rugcheck', rule: `warn if locked/burned LP < ${POLICY.warnLpLockedPct}%; pass otherwise. Soft. Uniswap v2-style or RugCheck figures only.` },
  { id: 'metadata', label: 'Metadata immutable', hard: false, weight: 2, applies: 'solana', source: 'goplus', rule: 'warn if metadata is mutable; pass if immutable. Soft.' },
  { id: 'dev', label: 'Creator history and holdings', hard: false, weight: 3, applies: 'solana', source: 'jupiter', rule: `warn if the creator holds > ${POLICY.warnDevBalancePct}% or has created ≥ ${POLICY.warnDevMints} tokens with few graduations. Soft.` },
];

export const WEIGHTS = Object.fromEntries(CHECK_CATALOG.map((c) => [c.id, c.weight]));

export function sourceUrl(src) {
  if (!src) return null;
  if (SOURCE_URLS[src]) return SOURCE_URLS[src];
  const first = String(src).split('+')[0].trim();
  return SOURCE_URLS[first] || SOURCE_URLS[first.split(' ')[0]] || null;
}

export function scoreOf(scan) {
  const checks = scan?.checks;
  if (!checks || !checks.length) return null;
  let earned = 0; let possible = 0;
  for (const c of checks) {
    if (!c || c.status === 'unknown' || c.status == null) continue;
    const w = WEIGHTS[c.id];
    if (w == null) continue;
    possible += w;
    if (c.status === 'pass') earned += w;
    else if (c.status === 'warn') earned += w / 2;
  }
  if (!possible) return null;
  return Math.round((100 * earned) / possible);
}

function authoritySet(v) {
  if (v == null || v === false) return false;
  if (typeof v === 'string' && /^(none|null|revoked|false|0x0{40}|)$/i.test(v.trim())) return false;
  return true;
}

export function derivedChecks(t, { now } = {}) {
  const at = now || null;
  const out = [];
  const liq = t.liq ?? null;
  if (liq != null) {
    const status = liq < POLICY.deskLiquidityUsd ? 'fail' : liq < POLICY.warnLiquidityUsd ? 'warn' : 'pass';
    const src = (t.sources || []).includes('dexscreener') ? 'dexscreener' : (t.sources || []).includes('coingecko') ? 'coingecko' : 'dexscreener';
    out.push({ id: 'liquidity', result: status, evidence: liq, source: sourceUrl(src), sourceId: src, hard: true, checkedAt: at, derived: true, note: 'Derived from the ranking snapshot, not a full live scan.' });
  }
  const top10 = t.top10Pct ?? t.gt?.holders?.dist?.top_10 ?? null;
  if (top10 != null) {
    const status = top10 > POLICY.maxTop10Pct ? 'fail' : top10 > POLICY.warnTop10Pct ? 'warn' : 'pass';
    const src = (t.sources || []).includes('geckoterminal') || t.gt ? 'geckoterminal' : 'goplus';
    out.push({ id: 'top10', result: status, evidence: Math.round(top10 * 100) / 100, source: sourceUrl(src), sourceId: src, hard: true, checkedAt: at, derived: true, note: 'Derived from the ranking snapshot, not a full live scan.' });
  }
  if (t.gt && t.chain === 'solana') {
    if (t.gt.mintAuthority != null) {
      const set = authoritySet(t.gt.mintAuthority);
      out.push({ id: 'mint_authority', result: set ? 'fail' : 'pass', evidence: set ? String(t.gt.mintAuthority) : 'none', source: sourceUrl('geckoterminal'), sourceId: 'geckoterminal', hard: true, checkedAt: at, derived: true, note: 'Derived from GeckoTerminal pool attributes already stored on this token, not a fresh RPC read.' });
    }
    if (t.gt.freezeAuthority != null) {
      const set = authoritySet(t.gt.freezeAuthority);
      out.push({ id: 'freeze_authority', result: set ? 'fail' : 'pass', evidence: set ? String(t.gt.freezeAuthority) : 'none', source: sourceUrl('geckoterminal'), sourceId: 'geckoterminal', hard: true, checkedAt: at, derived: true, note: 'Derived from GeckoTerminal pool attributes already stored on this token, not a fresh RPC read.' });
    }
  }
  return out;
}

export function formatChecks(scan, t, { now } = {}) {
  const official = (scan?.checks || []).map((c) => ({
    id: c.id,
    result: c.status,
    evidence: c.value ?? null,
    source: sourceUrl(c.source),
    sourceId: c.source || null,
    hard: !!c.hard,
    label: c.label || null,
    note: c.note || null,
    checkedAt: scan.scannedAt || null,
    derived: false,
  }));
  const seen = new Set(official.map((c) => c.id));
  return official.concat(derivedChecks(t, { now }).filter((c) => !seen.has(c.id)));
}

export const HISTORY_DAYS = 90;

export function appendHistory(ranked, prevHistory, { now } = {}) {
  const at = now || new Date().toISOString();
  const day = at.slice(0, 10);
  const history = {};
  for (const t of ranked) {
    const prev = (prevHistory && (prevHistory[t.slug] || prevHistory[t.id])) || { points: [], verdictChangedAt: null };
    const points = Array.isArray(prev.points) ? prev.points.slice() : [];
    const snap = { date: day, priceUsd: t.priceUsd ?? null, mcap: t.mcap ?? null, liq: t.liq ?? null, holders: t.holders ?? null, verdict: t.verdict ?? null, at };
    const idx = points.findIndex((p) => p.date === day);
    if (idx >= 0) points[idx] = snap;
    else points.push(snap);
    points.sort((a, b) => a.date.localeCompare(b.date));
    const trimmed = points.slice(-HISTORY_DAYS);
    const prior = [...trimmed].reverse().find((p) => p.date < day) || null;
    let changedAt = prev.verdictChangedAt || null;
    if (prior && prior.verdict !== snap.verdict) {
      const same = prev.from === prior.verdict && prev.to === snap.verdict && prev.verdictChangedAt;
      changedAt = same ? prev.verdictChangedAt : at;
      history[t.slug] = { verdictChangedAt: changedAt, from: prior.verdict, to: snap.verdict, points: trimmed };
    } else {
      history[t.slug] = { verdictChangedAt: changedAt, from: prev.from ?? null, to: prev.to ?? null, points: trimmed };
    }
    t.verdictChangedAt = changedAt;
    t.historyCount = trimmed.length;
  }
  return history;
}

export function rugsFromHistory(ranked, history, { now } = {}) {
  const at = Date.parse(now || new Date().toISOString());
  const rows = [];
  for (const t of ranked) {
    const h = history[t.slug];
    if (!h || h.to !== 'FAIL' || !h.verdictChangedAt) continue;
    const changed = Date.parse(h.verdictChangedAt);
    if (!Number.isFinite(changed) || at - changed > 24 * 3600 * 1000 || at - changed < -2 * 3600 * 1000) continue;
    rows.push({
      slug: t.slug, name: t.name, symbol: t.symbol, chain: t.chain || null, mcap: t.mcap ?? null,
      verdict: 'FAIL', previousVerdict: h.from ?? null, verdictChangedAt: h.verdictChangedAt,
    });
  }
  rows.sort((a, b) => String(b.verdictChangedAt).localeCompare(String(a.verdictChangedAt)));
  return {
    id: 'rugs-24h',
    title: 'Newly flagged FAIL in the last 24 hours',
    basis: 'Tokens whose stored daily history records a verdict transition to FAIL, with verdictChangedAt in the last 24 hours. First-seen FAIL rows are not included — we cannot know when they flipped before history began. The list stays empty until at least one such transition is recorded.',
    count: rows.length,
    rows,
  };
}

export const CATEGORY_RULES = [
  { id: 'dog', label: 'Dog-themed memecoins', fromTags: ['dog-themed-coins'], nameRe: /\b(doge|dogecoin|shib|shiba|woof|floki|puppy|pup|inu)\b/i },
  { id: 'cat', label: 'Cat-themed memecoins', fromTags: ['cat-themed-coins'], nameRe: /\b(cat|catecoin|mew|kitten|kitty|neko|popcat)\b/i },
  { id: 'frog', label: 'Frog-themed memecoins', fromTags: ['frog-themed-coins'], nameRe: /\b(pepe|pepecoin|frog|toad)\b/i },
  { id: 'ai', label: 'AI memecoins', fromTags: ['ai-meme-coins'], nameRe: /\b(ai|gpt|openai|claude|llm)\b/i },
  { id: 'pump-fun', label: 'Pump.fun ecosystem', fromTags: ['pump-fun'], nameRe: null },
  { id: 'bonk-fun', label: 'BONK.fun ecosystem', fromTags: ['letsbonk-fun-ecosystem'], nameRe: null },
  { id: 'four-meme', label: 'Four.meme (BNB)', fromTags: ['four-meme-ecosystem'], nameRe: null },
  { id: 'elon', label: 'Elon Musk-inspired', fromTags: ['elon-musk-inspired-coins'], nameRe: null },
  { id: 'parody', label: 'Parody memecoins', fromTags: ['parody-meme-coins'], nameRe: null },
  { id: 'solana-meme', label: 'Solana memecoins', fromTags: ['solana-meme-coins'], nameRe: null },
  { id: 'base-meme', label: 'Base memecoins', fromTags: ['base-meme-coins'], nameRe: null },
  { id: 'tron-meme', label: 'TRON memecoins', fromTags: ['tron-meme'], nameRe: null },
  { id: 'ton-meme', label: 'TON memecoins', fromTags: ['ton-meme-coins'], nameRe: null },
  { id: 'sui-meme', label: 'Sui memecoins', fromTags: ['sui-meme'], nameRe: null },
  { id: 'bitcoin-meme', label: 'Bitcoin memecoins', fromTags: ['bitcoin-meme'], nameRe: null },
  { id: 'chinese-meme', label: 'Chinese memecoins', fromTags: ['chinese-meme'], nameRe: null },
  { id: 'country', label: 'Country-themed memecoins', fromTags: ['country-themed-meme-coins'], nameRe: null },
];

const CG_TAG_LABEL = Object.fromEntries(MEME_CATEGORIES);

export function categoriesOf(t) {
  const tags = new Set(t.cats || []);
  const text = `${t.name || ''} ${t.symbol || ''}`;
  const out = [];
  for (const r of CATEGORY_RULES) {
    const tagged = r.fromTags.some((x) => tags.has(x));
    const named = r.nameRe ? r.nameRe.test(text) : false;
    if (!tagged && !named) continue;
    out.push({ id: r.id, via: tagged ? 'coingecko-tag' : 'name-or-symbol', tag: tagged ? r.fromTags.find((x) => tags.has(x)) : null });
  }
  return out;
}

export function categoryRuleText() {
  return 'A token is placed in a category if CoinGecko already tagged it with the mapped category id, or — only for dog, cat, frog and AI — if its name or symbol matches a documented word-boundary regular expression. Tags win when both apply. Tokens matching none of the rules are omitted from every category file. The generic CoinGecko meme-token tag is not used as a category of its own.';
}

function slim(t) {
  return { slug: t.slug, name: t.name, symbol: t.symbol, chain: t.chain || null, mcap: t.mcap ?? null, verdict: t.verdict ?? null, score: t.score ?? null, ch24h: t.ch24h ?? null };
}

export function buildChains(ranked) {
  const by = new Map();
  for (const t of ranked) {
    const chain = t.chain || 'unspecified';
    if (!by.has(chain)) by.set(chain, []);
    by.get(chain).push(t);
  }
  const totalMcap = ranked.reduce((a, t) => a + (t.mcap || 0), 0) || 0;
  const files = {};
  const index = [];
  for (const [chain, rows] of [...by.entries()].sort((a, b) => b[1].reduce((x, t) => x + (t.mcap || 0), 0) - a[1].reduce((x, t) => x + (t.mcap || 0), 0))) {
    const mcap = rows.reduce((a, t) => a + (t.mcap || 0), 0);
    const scanned = rows.filter((t) => t.verdict).length;
    const clear = rows.filter((t) => t.verdict === 'CLEAR').length;
    const body = {
      chain,
      rule: 'Tokens are grouped by the chain field already stored on the ranking row. Tokens with no chain (typically CoinGecko coins without a supported contract) are filed under “unspecified”.',
      count: rows.length,
      mcap,
      mcapShare: totalMcap ? mcap / totalMcap : null,
      scanned,
      clear,
      rows: rows.map(slim),
    };
    files[chain] = body;
    index.push({ chain, count: rows.length, mcap, mcapShare: body.mcapShare, scanned, clear, path: `v1/chains/${chain}.json` });
  }
  return { index, files };
}

export function buildCategories(ranked) {
  const by = new Map(CATEGORY_RULES.map((r) => [r.id, { rule: r, rows: [] }]));
  for (const t of ranked) {
    t.categories = categoriesOf(t);
    for (const c of t.categories) if (by.has(c.id)) by.get(c.id).rows.push({ t, via: c.via });
  }
  const files = {};
  const index = [];
  for (const r of CATEGORY_RULES) {
    const rec = by.get(r.id);
    const rows = rec.rows;
    if (!rows.length) continue;
    const mcap = rows.reduce((a, x) => a + (x.t.mcap || 0), 0);
    const body = {
      id: r.id,
      label: r.label,
      rule: categoryRuleText(),
      fromTags: r.fromTags,
      namePattern: r.nameRe ? String(r.nameRe) : null,
      count: rows.length,
      mcap,
      via: {
        'coingecko-tag': rows.filter((x) => x.via === 'coingecko-tag').length,
        'name-or-symbol': rows.filter((x) => x.via === 'name-or-symbol').length,
      },
      rows: rows.map((x) => ({ ...slim(x.t), via: x.via })),
    };
    files[r.id] = body;
    index.push({ id: r.id, label: r.label, count: rows.length, mcap, path: `v1/categories/${r.id}.json` });
  }
  return { index, files, rule: categoryRuleText() };
}

export function impliedMcapChange(ranked) {
  let prev = 0; let curr = 0; let n = 0;
  for (const t of ranked) {
    if (t.mcap == null || t.ch24h == null) continue;
    const denom = 1 + Number(t.ch24h) / 100;
    if (!(denom > 0)) continue;
    prev += t.mcap / denom;
    curr += t.mcap;
    n += 1;
  }
  return {
    impliedPrevMcap: n ? prev : null,
    impliedMcapChange24hPct: n && prev ? ((curr - prev) / prev) * 100 : null,
    coverage: n,
    basis: 'Implied from each ranked token that has both mcap and ch24h: previous mcap ≈ mcap / (1 + ch24h/100). Tokens missing either field are excluded. This is not a restated official market figure.',
  };
}

export function buildReport(ranked, { now, lists, chainIndex, rugs }) {
  const at = now || new Date().toISOString();
  const day = at.slice(0, 10);
  const mcap = ranked.reduce((a, t) => a + (t.mcap || 0), 0);
  const vol24 = ranked.reduce((a, t) => a + (t.vol24 || 0), 0);
  const scanned = ranked.filter((t) => t.verdict).length;
  const byV = { CLEAR: 0, DESK_PASS: 0, INCOMPLETE: 0, FAIL: 0 };
  for (const t of ranked) if (byV[t.verdict] != null) byV[t.verdict] += 1;
  const unscanned = ranked.length - scanned;
  const implied = impliedMcapChange(ranked);
  const gainers = (lists['gainers-24h']?.rows || ranked.filter((t) => t.ch24h != null).sort((a, b) => b.ch24h - a.ch24h)).slice(0, 10);
  const losers = ranked.filter((t) => t.ch24h != null).sort((a, b) => a.ch24h - b.ch24h).slice(0, 10);
  return {
    date: day,
    generated_at: at,
    count: ranked.length,
    mcap,
    vol24,
    mcapChange24h: implied,
    gainers: gainers.map(slim),
    losers: losers.map(slim),
    newLaunches: (lists['new-today']?.rows || []).map(slim),
    newlyFlaggedFail: (rugs?.rows || []).map((r) => ({ slug: r.slug, name: r.name, symbol: r.symbol, chain: r.chain, verdictChangedAt: r.verdictChangedAt, previousVerdict: r.previousVerdict })),
    chainShare: (chainIndex || []).map((c) => ({ chain: c.chain, count: c.count, mcap: c.mcap, mcapShare: c.mcapShare })),
    scanShare: {
      ranked: ranked.length,
      scanned,
      unscanned,
      ...byV,
      clearShareOfRanked: ranked.length ? byV.CLEAR / ranked.length : null,
      clearShareOfScanned: scanned ? byV.CLEAR / scanned : null,
      basis: 'CLEAR / DESK_PASS / INCOMPLETE / FAIL are live scan verdicts already stored on the ranking row. Unscanned tokens have a null verdict and are not treated as clear.',
    },
  };
}

export function atomFeed(reports, { site, now }) {
  const latest = reports[0];
  const updated = latest?.generated_at || now;
  const self = `${site}v1/reports/feed.xml`;
  const entries = reports.slice(0, 30).map((r) => {
    const url = `${site}v1/reports/${r.date}.json`;
    const summary = `Ranked ${r.count}; total mcap ${r.mcap == null ? 'n/a' : Math.round(r.mcap)}; 24h implied change ${r.mcapChange24h?.impliedMcapChange24hPct == null ? 'n/a' : r.mcapChange24h.impliedMcapChange24hPct.toFixed(2) + '%'}; new FAIL flags ${r.newlyFlaggedFail?.length ?? 0}.`;
    return `<entry><title>memecoin.markets daily report ${escXml(r.date)}</title><link href="${escXml(url)}"/><id>${escXml(url)}</id><updated>${escXml(r.generated_at || r.date)}</updated><summary>${escXml(summary)}</summary></entry>`;
  }).join('');
  return `<?xml version="1.0" encoding="utf-8"?><feed xmlns="http://www.w3.org/2005/Atom"><title>memecoin.markets daily reports</title><link href="${escXml(self)}" rel="self"/><link href="${escXml(site)}"/><id>${escXml(self)}</id><updated>${escXml(updated)}</updated><author><name>Blockchain Lab</name></author>${entries}</feed>`;
}

function escXml(s) {
  return String(s).replace(/[<>&"]/g, (ch) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[ch]);
}

export function methodologyDoc({ site }) {
  const checks = CHECK_CATALOG.map((c) => ({
    id: c.id,
    label: c.label,
    weight: c.weight,
    hard: c.hard,
    applies: c.applies,
    source: c.source,
    sourceUrl: sourceUrl(c.source),
    rule: c.rule,
  }));
  return {
    policy: POLICY,
    verdict: {
      FAIL: 'At least one measured hard fail. Do not treat as tradable.',
      INCOMPLETE: 'Not enough evidence; some hard checks could not be measured, and liquidity is below the desk bar.',
      DESK_PASS: 'Meets the desk liquidity bar with no measured hard fail, but some hard checks are unmeasured.',
      CLEAR: 'Every hard check measured and passed. Still not a buy recommendation.',
    },
    verdictRule: 'Hard checks with status fail flip the verdict to FAIL. If there is no hard fail but at least one hard check is unknown, the verdict is DESK_PASS when pool liquidity ≥ desk bar, otherwise INCOMPLETE. If every hard check is measured and passed, the verdict is CLEAR. Soft checks (hard=false) stay on the row and affect the score, but they do not flip the verdict.',
    score: {
      range: '0-100 or null',
      formula: 'For measured official scan checks that have a catalog weight: pass contributes the full weight, warn half, fail zero. unknown checks are excluded from both the earned and possible totals. score = round(100 * earned / possible). null if the token has no official scan checks, or none of them are measured. Derived snapshot checks are listed on the token but do not enter the score.',
    },
    checks,
    sources: SOURCE_URLS,
    history: `One snapshot per UTC day (price, mcap, liq, holders, verdict) is appended to v1/history/<slug>.json, carried forward from the previous Pages deploy (v1/authority-state.json). Same-day rebuilds overwrite that day's point. Points older than ${HISTORY_DAYS} days are dropped. verdictChangedAt is set only when a previous day's stored verdict differs from today's; the first day a token appears does not invent a change time.`,
    rugs24h: 'Published from stored verdict transitions to FAIL whose verdictChangedAt is in the last 24 hours. Empty until history has recorded at least one such transition.',
    disclaimer: 'Evidence, not advice. Every figure names its upstream source. A CLEAR verdict is not a buy signal.',
    license: 'MIT',
    docs: `${site || ''}docs/METHODOLOGY.md`,
  };
}

export function tokensCsv(ranked) {
  const cols = ['slug', 'name', 'symbol', 'chain', 'address', 'rank', 'priceUsd', 'mcap', 'liq', 'holders', 'vol24', 'ch24h', 'verdict', 'score', 'verdictChangedAt', 'scannedAt', 'createdAt'];
  const esc = (v) => {
    if (v == null) return '';
    const s = String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [cols.join(',')];
  for (const t of ranked) {
    lines.push(cols.map((k) => esc(t[k] ?? (k === 'verdict' ? t.verdict : null))).join(','));
  }
  return lines.join('\n') + '\n';
}

export function datasetJson({ site, now, ranked, history, reports, lists }) {
  const historyPoints = Object.values(history || {}).reduce((a, h) => a + (h.points?.length || 0), 0);
  const scanned = ranked.filter((t) => t.verdict).length;
  return {
    '@context': 'https://schema.org',
    '@type': 'Dataset',
    name: 'memecoin.markets ranked memecoin market and safety dataset',
    description: 'Daily-refreshed rankings, safety-scan checks, history and reports for memecoins, built only from free public sources (CoinGecko, DexScreener, GeckoTerminal, RugCheck, GoPlus, honeypot.is, Jupiter, public RPCs). Evidence, not advice.',
    url: 'https://memecoin.markets/data',
    identifier: `${site}v1/dataset.json`,
    license: 'https://opensource.org/licenses/MIT',
    isAccessibleForFree: true,
    creator: { '@type': 'Organization', name: 'Blockchain Lab', url: 'https://blockchainlab.com' },
    dateModified: now,
    temporalCoverage: now ? now.slice(0, 10) : null,
    keywords: ['memecoin', 'solana', 'token safety', 'rug check', 'market cap'],
    measurementTechnique: `${site}v1/methodology.json`,
    variableMeasured: ['priceUsd', 'mcap', 'liq', 'holders', 'verdict', 'score', 'ch24h'],
    distribution: [
      { '@type': 'DataDownload', encodingFormat: 'application/json', contentUrl: `${site}v1/markets.json` },
      { '@type': 'DataDownload', encodingFormat: 'application/json', contentUrl: `${site}v1/tokens/index.json` },
      { '@type': 'DataDownload', encodingFormat: 'text/csv', contentUrl: `${site}v1/export/tokens.csv` },
      { '@type': 'DataDownload', encodingFormat: 'application/json', contentUrl: `${site}v1/dataset.json` },
    ],
    recordCounts: {
      ranked: ranked.length,
      scanned,
      historyPoints,
      reports: (reports || []).length,
      lists: Object.keys(lists || {}).length,
    },
    updateFrequency: 'Rankings rebuild about every 30 minutes. History and the daily report append one snapshot per UTC day. See v1/methodology.json.',
    citation: `Blockchain Lab. memecoin.markets ranked memecoin market and safety dataset. MIT. ${site}v1/dataset.json`,
  };
}

export function badgeJson(t) {
  const v = t.verdict || 'UNSCANNED';
  const day = (t.scannedAt || t.verdictChangedAt || '').slice(0, 10);
  const bits = [v];
  if (t.score != null) bits.push(String(t.score));
  if (day) bits.push(day);
  const color = { CLEAR: 'brightgreen', DESK_PASS: 'green', INCOMPLETE: 'yellow', FAIL: 'red', UNSCANNED: 'lightgrey' }[v] || 'lightgrey';
  return {
    schemaVersion: 1,
    label: 'memecoin.markets',
    message: bits.join(' · '),
    color,
    cacheSeconds: 1800,
    namedLogo: undefined,
  };
}

export function badgeSvg(t, xmlEsc) {
  const v = t.verdict || 'UNSCANNED';
  const score = t.score != null ? ` ${t.score}` : '';
  const day = (t.scannedAt || '').slice(0, 10);
  const label = 'Scanned on memecoin.markets';
  const mid = `${v}${score}`;
  const right = day || '';
  const w1 = 8 + label.length * 6.4;
  const w2 = 12 + mid.length * 7;
  const w3 = right ? 10 + right.length * 6.4 : 0;
  const w = w1 + w2 + w3;
  const COL = { CLEAR: '#16a34a', DESK_PASS: '#65a30d', INCOMPLETE: '#ca8a04', FAIL: '#dc2626' };
  const dateRect = right ? `<rect x="${w1 + w2}" width="${w3}" height="20" fill="#374151"/><text x="${w1 + w2 + 5}" y="14">${xmlEsc(right)}</text>` : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="20" role="img" aria-label="${xmlEsc(label)}: ${xmlEsc(mid)}${right ? ' ' + xmlEsc(right) : ''}"><title>${xmlEsc((t.symbol || t.name || t.slug || 'token') + ' — ' + label + ': ' + mid + (right ? ' ' + right : ''))}</title><rect width="${w1}" height="20" fill="#1f2937"/><rect x="${w1}" width="${w2}" height="20" fill="${COL[v] || '#6b7280'}"/><g fill="#fff" font-family="Verdana,DejaVu Sans,sans-serif" font-size="11"><text x="6" y="14">${xmlEsc(label)}</text><text x="${w1 + 6}" y="14">${xmlEsc(mid)}</text>${dateRect}</g></svg>`;
}

function schema(title, props, required) {
  return { $schema: 'https://json-schema.org/draft/2020-12/schema', title, type: 'object', additionalProperties: true, required: required || [], properties: props };
}

export function schemaBundle() {
  const check = { type: 'object', required: ['id', 'result'], properties: { id: { type: 'string' }, result: { type: 'string' }, evidence: {}, source: { type: ['string', 'null'] }, checkedAt: { type: ['string', 'null'] } } };
  return {
    'token.json': schema('v1/tokens/{slug}.json', { token: { type: 'object', properties: { slug: { type: 'string' }, checks: { type: 'array', items: check }, score: { type: ['number', 'null'] }, verdict: { type: ['string', 'null'] }, verdictChangedAt: { type: ['string', 'null'] } } } }, ['token']),
    'history.json': schema('v1/history/{slug}.json', { slug: { type: 'string' }, verdictChangedAt: { type: ['string', 'null'] }, points: { type: 'array', items: { type: 'object', required: ['date'], properties: { date: { type: 'string' }, priceUsd: { type: ['number', 'null'] }, mcap: { type: ['number', 'null'] }, liq: { type: ['number', 'null'] }, holders: { type: ['number', 'null'] }, verdict: { type: ['string', 'null'] } } } } }, ['slug', 'points']),
    'report.json': schema('v1/reports/{date}.json', { date: { type: 'string' }, mcap: { type: 'number' }, scanShare: { type: 'object' }, gainers: { type: 'array' }, losers: { type: 'array' } }, ['date']),
    'methodology.json': schema('v1/methodology.json', { policy: { type: 'object' }, checks: { type: 'array' }, score: { type: 'object' }, verdictRule: { type: 'string' } }, ['policy', 'checks', 'verdictRule']),
    'dataset.json': schema('v1/dataset.json', { '@type': { const: 'Dataset' }, recordCounts: { type: 'object' }, license: { type: 'string' } }, ['@type', 'recordCounts']),
    'badge.json': schema('v1/badge/{slug}.json', { schemaVersion: { const: 1 }, label: { type: 'string' }, message: { type: 'string' }, color: { type: 'string' } }, ['schemaVersion', 'label', 'message']),
    'chain.json': schema('v1/chains/{chain}.json', { chain: { type: 'string' }, rows: { type: 'array' }, rule: { type: 'string' } }, ['chain', 'rows']),
    'category.json': schema('v1/categories/{id}.json', { id: { type: 'string' }, rows: { type: 'array' }, rule: { type: 'string' } }, ['id', 'rows']),
    'lists.json': schema('v1/lists/{id}.json', { id: { type: 'string' }, count: { type: 'number' }, rows: { type: 'array' }, basis: { type: 'string' } }, ['id', 'count', 'rows']),
  };
}

export function enrichRanked(ranked, { scans = {}, now, prevHistory = {} } = {}) {
  for (const t of ranked) {
    const scan = (t.scan && t.scan.checks) ? t.scan : (scans[t.id] || null);
    t.verdict = t.verdict || scan?.verdict || null;
    t.checks = formatChecks(scan, t, { now });
    t.score = scoreOf(scan);
    t.scannedAt = scan?.scannedAt || null;
  }
  const history = appendHistory(ranked, prevHistory, { now });
  return history;
}
