// Unit tests for the rankings product: no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keccak_256 } from '@noble/hashes/sha3';
import { bytesToHex } from '@noble/hashes/utils';
import { HONEY_SELECTOR, encodeHoneyCheck, decodeHoneyResult, TEST_WEI } from '../src/sources/honeysim.js';
import { checkUrls, hostOf } from '../src/sources/phishing.js';
import { primaryContract, normaliseMarket } from '../src/sources/coingecko.js';
import { price, usd, spark } from '../scripts/lib/format.mjs';
import { checksum } from '../scripts/lib/collect.mjs';
import { buildData } from '../scripts/lib/pages.mjs';
import { tokenPage, indexable } from '../scripts/lib/token-page.mjs';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { slugify, assignSlugs, buildLists, buildPairs, badgeSvg, writeFeeds, OMITTED_LISTS } from '../scripts/lib/feeds.mjs';
import { scoreOf, formatChecks, appendHistory, rugsFromHistory, categoriesOf, buildReport, impliedMcapChange, tokensCsv, datasetJson, badgeJson, methodologyDoc, schemaBundle, enrichRanked } from '../scripts/lib/authority.mjs';

test('honeyCheck selector matches keccak256 of the fork ABI signature', () => {
  assert.equal(HONEY_SELECTOR, '0x' + bytesToHex(keccak_256('honeyCheck(address,address)')).slice(0, 8));
  const data = encodeHoneyCheck('0x6982508145454Ce325dDbE47a25d4ec3d2311933', '0x7a250d5630B4cF539739dF2C5dAcb4c659F2488D');
  assert.equal(data.length, 2 + 8 + 128);
  assert.match(data, /6982508145454ce325ddbe47a25d4ec3d2311933/);
});

test('decodeHoneyResult: clean token, taxed token, honeypot', () => {
  const w = (n) => BigInt(n).toString(16).padStart(64, '0');
  const enc = (buy, sell, exp) => '0x' + [buy, 0, sell, 90000, 40000, exp].map(w).join('');
  const clean = decodeHoneyResult(enc(1000n, (TEST_WEI * 994n) / 1000n, 1000n));
  assert.equal(clean.honeypot, false); assert.equal(clean.buyTaxPct, 0); assert.ok(Math.abs(clean.roundTripLossPct - 0.6) < 1e-9);
  const taxed = decodeHoneyResult(enc(900n, (TEST_WEI * 80n) / 100n, 1000n));
  assert.equal(taxed.buyTaxPct, 10); assert.equal(taxed.sellTaxPct, 10);
  assert.equal(decodeHoneyResult(enc(1000n, 0n, 1000n)).honeypot, true);
  assert.throws(() => decodeHoneyResult('0x00'));
});

test('phishing deny-list matches parent domains and respects allow', () => {
  const list = { deny: new Set(['evil.com', 'scam.io']), allow: new Set(['ok.scam.io']) };
  assert.deepEqual(checkUrls(['https://www.evil.com/x', 'https://app.evil.com', 'https://ok.scam.io', 'https://good.org'], list).flagged, ['evil.com', 'app.evil.com']);
  assert.equal(hostOf('not a url'), null);
});

test('CoinGecko primary contract: chain priority, EVM lowercase, unsupported -> null', () => {
  assert.deepEqual(primaryContract({ ethereum: '0xABC0000000000000000000000000000000000001', solana: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263' }).chain, 'solana');
  assert.equal(primaryContract({ 'binance-smart-chain': '0xABC0000000000000000000000000000000000001' }).address, '0xabc0000000000000000000000000000000000001');
  assert.equal(primaryContract({ dogechain: '0x1' }), null);
  assert.equal(normaliseMarket({ id: 'bonk', symbol: 'bonk', current_price: '0.00001' }).symbol, 'BONK');
});

test('EIP-55 checksum (spec vectors)', () => {
  for (const a of ['0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed', '0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359', '0xdbF03B407c01E7cD3CBea99509d93f8DDDC8C6FB']) assert.equal(checksum(a.toLowerCase()), a);
});

test('formatting: subscript zeros, compact USD, sparkline', () => {
  assert.equal(price(0.000003464), '$0.0₅3464');
  assert.equal(price(0.08687), '$0.08687');
  assert.equal(usd(304887553), '$304.89M');
  assert.match(spark([1, 2, 3, 2, 4]), /<svg[^>]+class="spark up/);
  assert.equal(spark([1]), '');
});

const tok = (o) => ({ sources: ['coingecko'], cats: [], links: [], ...o });
test('rankings: suspicious caps unranked, gainers filtered, token page SEO', () => {
  const now = new Date().toISOString();
  const tokens = [
    tok({ id: 'solana:A1', chain: 'solana', address: 'A1', path: 'token/solana/A1/', cg: 'aaa', name: 'Alpha', symbol: 'AAA', mcap: 5e8, vol24: 2e7, liq: 3e6, ch24h: 12, priceUsd: 0.5 }),
    tok({ id: 'base:0xbad', chain: 'base', address: '0xbad', path: 'token/base/0xbad/', cg: 'bad', name: 'Bad', symbol: 'BAD', mcap: 9e10, vol24: 7000, liq: 12000, ch24h: 900 }),
    tok({ id: 'solana:N1', chain: 'solana', address: 'N1', path: 'token/solana/N1/', sources: ['dex', 'dexscreener'], name: 'New', symbol: 'NEW', mcap: 2e6, vol24: 3e5, liq: 6e4, ch24h: 5000, createdAt: now }),
  ];
  const d = buildData(tokens, { built: now, trending: [], boosted: [] });
  assert.deepEqual(d.ranked.map((t) => t.symbol), ['AAA', 'NEW']);
  assert.equal(tokens[1].suspicious, true);
  assert.deepEqual(d.gainers.map((t) => t.symbol), ['AAA'], 'launch-day DEX token excluded from gainers');
  assert.equal(indexable(tokens[1]), false);
  const html = tokenPage({ site: 'https://memecoin.markets/', built: now }, tokens[0], { scan: null, related: [], ctx: { ranked: 2 } });
  assert.match(html, /<title>Alpha \(AAA\) Price, Chart &amp; Safety Scan/);
  assert.match(html, /<link rel="canonical" href="https:\/\/memecoin.markets\/token\/solana\/A1\/">/);
  assert.match(html, /"@type":"FinancialProduct"/);
  assert.match(html, /"@type":"BreadcrumbList"/);
  assert.match(html, /<meta name="robots" content="index,follow/);
  assert.match(html, /<meta property="og:title"/);
  assert.match(html, /href="\.\.\/\.\.\/\.\.\/guides\/uk-memecoin-tax\/"/);
  const ld = JSON.parse(html.match(/<script type="application\/ld\+json">(.*?)<\/script>/s)[1]);
  assert.equal(ld['@graph'].length, 4); assert.equal(ld['@graph'][3]['@type'], 'FAQPage');
});


test('slugify: url-safe, strips zero-width and punctuation, empty fallback path', () => {
  assert.equal(slugify('PEPE'), 'pepe');
  assert.equal(slugify('Shiba Inu'), 'shiba-inu');
  assert.equal(slugify('AB\u200aR'), 'abr');
  assert.equal(slugify('Global Oil Trust Fund!'), 'global-oil-trust-fund');
  assert.equal(slugify('微臣猫'), '');
});

test('assignSlugs: short slug to larger mcap, collisions add chain then address', () => {
  const tokens = [
    { id: 'solana:1', name: 'Pepe', symbol: 'PEPE', chain: 'solana', address: 'PEpe111111', mcap: 1e9 },
    { id: 'base:1', name: 'Pepe', symbol: 'PEPE', chain: 'base', address: '0xpepe0001', mcap: 1e6 },
    { id: 'base:2', name: 'Pepe', symbol: 'PEPE', chain: 'base', address: '0xpepe0002', mcap: 5e5 },
    { id: 'x:1', name: '微臣猫', symbol: '微臣猫', chain: 'bsc', address: '0xcat00001', mcap: 1e4 },
  ];
  assignSlugs(tokens);
  assert.equal(tokens.find((t) => t.id === 'solana:1').slug, 'pepe');
  assert.equal(tokens.find((t) => t.id === 'base:1').slug, 'pepe-base');
  assert.equal(tokens.find((t) => t.id === 'base:2').slug, 'pepe-base-0xpepe00');
  assert.match(tokens.find((t) => t.id === 'x:1').slug, /^token-bsc/);
  assert.equal(new Set(tokens.map((t) => t.slug)).size, tokens.length);
});

test('lists: new-today, gainers, safest-solana, top-100 from real fields', () => {
  assert.deepEqual(OMITTED_LISTS, []);
  const now = '2026-12-01T12:00:00.000Z';
  const ranked = [
    { id: 'solana:bonk', name: 'Bonk', symbol: 'BONK', chain: 'solana', mcap: 2e9, ch24h: 5, createdAt: '2025-01-01T00:00:00.000Z', verdict: 'CLEAR' },
    { id: 'solana:new', name: 'Fresh', symbol: 'NEW', chain: 'solana', mcap: 2e6, ch24h: 80, createdAt: '2026-12-01T06:00:00.000Z', verdict: null },
    { id: 'base:x', name: 'OldFail', symbol: 'FAILME', chain: 'base', mcap: 3e6, ch24h: -10, createdAt: '2024-01-01T00:00:00.000Z', verdict: 'FAIL' },
    { id: 'solana:desk', name: 'Desk', symbol: 'DESK', chain: 'solana', mcap: 9e8, ch24h: 2, createdAt: '2025-06-01T00:00:00.000Z', verdict: 'DESK_PASS' },
    { id: 'eth:unscanned', name: 'Nope', symbol: 'NOPE', chain: 'ethereum', mcap: 5e9, ch24h: 1, createdAt: null, verdict: null },
  ];
  assignSlugs(ranked);
  const lists = buildLists(ranked, { now });
  assert.equal(lists['new-today'].count, 1);
  assert.equal(lists['new-today'].rows[0].symbol, 'NEW');
  assert.equal(lists['gainers-24h'].rows[0].symbol, 'NEW');
  assert.deepEqual(lists['safest-solana'].rows.map((r) => r.symbol), ['BONK', 'DESK']);
  assert.equal(lists['top-100'].count, 5);
  assert.equal(lists['top-100'].rows[0].symbol, 'NOPE');
  assert.equal(lists['rugs-24h'], undefined, 'buildLists itself does not invent rugs-24h');
});

test('compare pairs: 50 pairs from top mcap, slug a-vs-b', () => {
  const ranked = Array.from({ length: 16 }, (_, i) => ({ id: `c:${i}`, name: `T${i}`, symbol: `T${i}`, chain: 'solana', address: `Addr${i}xxxxxx`, mcap: 1e9 - i, verdict: 'CLEAR' }));
  assignSlugs(ranked);
  const { count, pairs } = buildPairs(ranked, { limit: 50 });
  assert.equal(count, 50);
  assert.equal(pairs.length, 50);
  assert.equal(pairs[0].slug, `${ranked[0].slug}-vs-${ranked[1].slug}`);
  assert.equal(pairs[0].a.symbol, 'T0');
  assert.equal(new Set(pairs.map((p) => p.slug)).size, 50);
});

test('badge SVG shows Scanned on memecoin.markets and the real verdict, escapes XML', () => {
  const svg = badgeSvg({ symbol: 'BONK & CO', name: 'Bonk', verdict: 'CLEAR', slug: 'bonk' });
  assert.match(svg, /Scanned on memecoin.markets/);
  assert.match(svg, />CLEAR</);
  assert.match(svg, /#16a34a/);
  assert.match(svg, /BONK &amp; CO/);
  assert.equal(badgeSvg({ symbol: 'X', verdict: 'FAIL' }).includes('#dc2626'), true);
  assert.match(badgeSvg({ symbol: 'Y' }), /UNSCANNED/);
});

test('writeFeeds writes token JSON, lists, pairs, badges; not rugs-24h', () => {
  const out = mkdtempSync(join(tmpdir(), 'mm-feeds-'));
  const ranked = [
    { id: 'solana:bonk', path: 'token/solana/DezX/', name: 'Bonk', symbol: 'BONK', chain: 'solana', address: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', mcap: 2e9, priceUsd: 0.02, liq: 1e7, holders: 70000, ch24h: 4, createdAt: '2022-12-01T00:00:00.000Z', verdict: 'CLEAR', sources: ['coingecko'] },
    { id: 'solana:new', path: 'token/solana/New/', name: 'Fresh', symbol: 'NEW', chain: 'solana', address: 'NewTokenAddr11111111111111111111111111111', mcap: 2e6, priceUsd: 1, liq: 5e4, holders: 100, ch24h: 40, createdAt: '2026-12-01T06:00:00.000Z', verdict: 'DESK_PASS', sources: ['dex'] },
  ];
  const write = (name, data) => {
    const f = join(out, 'v1', name);
    mkdirSync(join(f, '..'), { recursive: true });
    writeFileSync(f, JSON.stringify(data));
  };
  const result = writeFeeds(out, { site: 'https://blockchains.github.io/memecoin-markets/', write, ranked, now: '2026-12-01T12:00:00.000Z' });
  assert.equal(result.slugs, 2);
  assert.deepEqual(result.omitted, []);
  assert.equal(result.badges, 2);
  const idx = JSON.parse(readFileSync(join(out, 'v1/tokens/index.json'), 'utf8'));
  assert.equal(idx.count, 2);
  assert.deepEqual(Object.keys(idx.tokens[0]).sort(), ['chain', 'mcap', 'name', 'score', 'slug', 'symbol', 'verdict', 'verdictChangedAt']);
  const tok = JSON.parse(readFileSync(join(out, `v1/tokens/${idx.tokens[0].slug}.json`), 'utf8'));
  assert.equal(tok.token.symbol, 'BONK');
  assert.equal(tok.token.verdict, 'CLEAR');
  assert.equal(tok.token.marketUrl, `https://memecoin.markets/token/${idx.tokens[0].slug}`);
  assert.ok(Array.isArray(tok.token.checks));
  assert.equal('score' in tok.token, true);
  const rugs = JSON.parse(readFileSync(join(out, 'v1/lists/rugs-24h.json'), 'utf8'));
  assert.equal(rugs.count, 0);
  assert.match(rugs.basis, /stays empty until at least one such transition/);
  const lists = JSON.parse(readFileSync(join(out, 'v1/lists/index.json'), 'utf8'));
  assert.ok(lists.lists.some((x) => x.id === 'rugs-24h'));
  for (const id of ['new-today', 'gainers-24h', 'safest-solana', 'top-100', 'rugs-24h']) assert.ok(existsSync(join(out, `v1/lists/${id}.json`)), id);
  const pairs = JSON.parse(readFileSync(join(out, 'v1/compare/pairs.json'), 'utf8'));
  assert.equal(pairs.count, 1);
  const svg = readFileSync(join(out, `v1/badge/${idx.tokens[0].slug}.svg`), 'utf8');
  assert.match(svg, /Scanned on memecoin.markets/);
  assert.match(svg, /CLEAR/);
});

test('scoreOf: weighted pass/warn/fail, unknown excluded, empty scan is null', () => {
  assert.equal(scoreOf(null), null);
  assert.equal(scoreOf({ checks: [] }), null);
  assert.equal(scoreOf({ checks: [{ id: 'mint_authority', status: 'unknown' }] }), null);
  // mint 15 + freeze 15 = 30; pass+fail → 15/30 = 50
  assert.equal(scoreOf({ checks: [{ id: 'mint_authority', status: 'pass' }, { id: 'freeze_authority', status: 'fail' }] }), 50);
  // warn contributes half: 15/2 / 15 = 50
  assert.equal(scoreOf({ checks: [{ id: 'mint_authority', status: 'warn' }] }), 50);
});

test('formatChecks: official scan rows plus derived liquidity, with source URL and checkedAt', () => {
  const scan = { scannedAt: '2026-12-01T10:00:00.000Z', checks: [{ id: 'honeypot', label: 'Not a honeypot', status: 'pass', value: 'sell simulated ok', source: 'honeypot.is', hard: true }] };
  const t = { liq: 50000, sources: ['dexscreener'], name: 'Pepe', symbol: 'PEPE' };
  const rows = formatChecks(scan, t, { now: '2026-12-01T12:00:00.000Z' });
  assert.equal(rows[0].id, 'honeypot');
  assert.equal(rows[0].result, 'pass');
  assert.equal(rows[0].evidence, 'sell simulated ok');
  assert.match(rows[0].source, /^https:\/\//);
  assert.equal(rows[0].checkedAt, '2026-12-01T10:00:00.000Z');
  assert.equal(rows[0].derived, false);
  const liq = rows.find((c) => c.id === 'liquidity');
  assert.equal(liq.result, 'pass');
  assert.equal(liq.evidence, 50000);
  assert.equal(liq.derived, true);
});

test('history is append-only daily; verdictChangedAt only after a real transition; rugs-24h empty then filled', () => {
  const t = { id: 'solana:x', slug: 'bonk', name: 'Bonk', symbol: 'BONK', chain: 'solana', priceUsd: 0.02, mcap: 1e9, liq: 1e6, holders: 100, verdict: 'CLEAR' };
  const d1 = appendHistory([t], {}, { now: '2026-12-01T12:00:00.000Z' });
  assert.equal(d1.bonk.points.length, 1);
  assert.equal(d1.bonk.verdictChangedAt, null);
  assert.equal(t.verdictChangedAt, null);
  const firstRugs = rugsFromHistory([t], d1, { now: '2026-12-01T12:00:00.000Z' });
  assert.equal(firstRugs.count, 0);
  assert.match(firstRugs.basis, /stays empty until at least one such transition/);
  // same day overwrite, not a second point
  t.priceUsd = 0.03;
  const d1b = appendHistory([t], d1, { now: '2026-12-01T18:00:00.000Z' });
  assert.equal(d1b.bonk.points.length, 1);
  assert.equal(d1b.bonk.points[0].priceUsd, 0.03);
  // next day CLEAR -> FAIL
  t.verdict = 'FAIL';
  const d2 = appendHistory([t], d1b, { now: '2026-12-02T08:00:00.000Z' });
  assert.equal(d2.bonk.points.length, 2);
  assert.equal(d2.bonk.verdictChangedAt, '2026-12-02T08:00:00.000Z');
  assert.equal(d2.bonk.from, 'CLEAR');
  assert.equal(d2.bonk.to, 'FAIL');
  const rugs = rugsFromHistory([t], d2, { now: '2026-12-02T09:00:00.000Z' });
  assert.equal(rugs.count, 1);
  assert.equal(rugs.rows[0].slug, 'bonk');
  assert.equal(rugs.rows[0].previousVerdict, 'CLEAR');
  // 25 hours later it drops out
  assert.equal(rugsFromHistory([t], d2, { now: '2026-12-03T10:00:00.000Z' }).count, 0);
});

test('categories: CoinGecko tag wins; dog/cat/frog/AI also match documented name patterns; no invented tags', () => {
  assert.deepEqual(categoriesOf({ name: 'Random', symbol: 'XYZ', cats: [] }).map((c) => c.id), []);
  const tagged = categoriesOf({ name: 'Anything', symbol: 'X', cats: ['dog-themed-coins'] });
  assert.equal(tagged[0].id, 'dog');
  assert.equal(tagged[0].via, 'coingecko-tag');
  assert.equal(categoriesOf({ name: 'Dogecoin', symbol: 'DOGE', cats: [] })[0].via, 'name-or-symbol');
  assert.ok(categoriesOf({ name: 'Pepe', symbol: 'PEPE', cats: [] }).some((c) => c.id === 'frog'));
  assert.ok(categoriesOf({ name: 'AI Doge', symbol: 'AIDOGE', cats: [] }).some((c) => c.id === 'ai'));
});

test('daily report, implied mcap change, csv, dataset, badge JSON, methodology and schemas', () => {
  const ranked = [
    { slug: 'doge', name: 'Dogecoin', symbol: 'DOGE', chain: null, mcap: 100, ch24h: 0, verdict: 'CLEAR', score: 90, scannedAt: '2026-12-01T10:00:00.000Z' },
    { slug: 'new', name: 'Fresh', symbol: 'NEW', chain: 'solana', mcap: 50, ch24h: 100, verdict: null, score: null, createdAt: '2026-12-01T06:00:00.000Z' },
    { slug: 'bad', name: 'Bad', symbol: 'BAD', chain: 'base', mcap: 10, ch24h: -50, verdict: 'FAIL', score: 10 },
  ];
  const implied = impliedMcapChange(ranked);
  // prev = 100/1 + 50/2 + 10/0.5 = 100+25+20 = 145; curr=160; change = 15/145
  assert.equal(implied.coverage, 3);
  assert.ok(Math.abs(implied.impliedPrevMcap - 145) < 1e-9);
  const lists = { 'new-today': { rows: [ranked[1]] }, 'gainers-24h': { rows: [ranked[1]] }, 'rugs-24h': { rows: [] } };
  const report = buildReport(ranked, { now: '2026-12-01T12:00:00.000Z', lists, chainIndex: [{ chain: 'solana', count: 1, mcap: 50, mcapShare: 0.3 }], rugs: lists['rugs-24h'] });
  assert.equal(report.date, '2026-12-01');
  assert.equal(report.mcap, 160);
  assert.equal(report.scanShare.CLEAR, 1);
  assert.equal(report.scanShare.unscanned, 1);
  assert.equal(report.newLaunches[0].slug, 'new');
  assert.equal(report.newlyFlaggedFail.length, 0);
  const csv = tokensCsv(ranked);
  assert.match(csv, /^slug,name,symbol,chain,address,rank,priceUsd,mcap/);
  assert.match(csv, /\ndoge,Dogecoin,DOGE,,/);
  const ds = datasetJson({ site: 'https://example/', now: '2026-12-01T12:00:00.000Z', ranked, history: {}, reports: [{ date: '2026-12-01' }], lists });
  assert.equal(ds['@type'], 'Dataset');
  assert.equal(ds.recordCounts.ranked, 3);
  assert.match(ds.license, /MIT/);
  const b = badgeJson(ranked[0]);
  assert.equal(b.schemaVersion, 1);
  assert.match(b.message, /CLEAR/);
  assert.match(b.message, /90/);
  assert.match(b.message, /2026-12-01/);
  const meth = methodologyDoc({ site: 'https://example/' });
  assert.ok(meth.checks.length >= 15);
  assert.ok(meth.checks.every((c) => c.weight > 0 && c.rule && c.sourceUrl));
  assert.match(meth.verdictRule, /Hard checks/);
  const schemas = schemaBundle();
  for (const name of ['token.json', 'history.json', 'report.json', 'methodology.json', 'dataset.json', 'badge.json']) assert.ok(schemas[name].$schema);
});

test('writeFeeds authority outputs: methodology, history, report, feed, chains, categories, dataset, csv, schema, badge json', () => {
  const out = mkdtempSync(join(tmpdir(), 'mm-auth-'));
  const ranked = [
    { id: 'coin:dogecoin', path: 'coin/dogecoin/', name: 'Dogecoin', symbol: 'DOGE', chain: null, mcap: 9e9, priceUsd: 0.06, liq: null, holders: null, ch24h: 2, verdict: null, sources: ['coingecko'], cats: ['dog-themed-coins'] },
    { id: 'solana:bonk', path: 'token/solana/DezX/', name: 'Bonk', symbol: 'BONK', chain: 'solana', address: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', mcap: 2e9, priceUsd: 0.02, liq: 1e7, holders: 70000, ch24h: 4, createdAt: '2022-12-01T00:00:00.000Z', verdict: 'CLEAR', sources: ['coingecko'], scan: { verdict: 'CLEAR', scannedAt: '2026-12-01T10:00:00.000Z', checks: [{ id: 'mint_authority', label: 'Mint authority revoked', status: 'pass', value: 'none', source: 'solana-rpc', hard: true }, { id: 'freeze_authority', status: 'pass', value: 'none', source: 'solana-rpc', hard: true }] } },
  ];
  const write = (name, data) => {
    const f = join(out, 'v1', name);
    mkdirSync(join(f, '..'), { recursive: true });
    writeFileSync(f, JSON.stringify(data));
  };
  writeFeeds(out, { site: 'https://blockchains.github.io/memecoin-markets/', write, ranked, now: '2026-12-01T12:00:00.000Z' });
  const meth = JSON.parse(readFileSync(join(out, 'v1/methodology.json'), 'utf8'));
  assert.ok(meth.checks.length >= 15);
  const hist = JSON.parse(readFileSync(join(out, 'v1/history/bonk.json'), 'utf8'));
  assert.equal(hist.points.length, 1);
  assert.equal(hist.points[0].verdict, 'CLEAR');
  assert.equal(hist.verdictChangedAt, null);
  const tok = JSON.parse(readFileSync(join(out, 'v1/tokens/bonk.json'), 'utf8')).token;
  assert.ok(tok.checks.some((c) => c.id === 'mint_authority' && c.result === 'pass' && c.source));
  assert.equal(tok.score, 100);
  const report = JSON.parse(readFileSync(join(out, 'v1/reports/latest.json'), 'utf8'));
  assert.equal(report.date, '2026-12-01');
  assert.ok(report.mcap > 0);
  assert.ok(existsSync(join(out, 'v1/reports/2026-12-01.json')));
  assert.match(readFileSync(join(out, 'v1/reports/feed.xml'), 'utf8'), /<feed xmlns="http:\/\/www.w3.org\/2005\/Atom">/);
  const dog = JSON.parse(readFileSync(join(out, 'v1/categories/dog.json'), 'utf8'));
  assert.ok(dog.rows.some((r) => r.symbol === 'DOGE'));
  assert.ok(existsSync(join(out, 'v1/chains/solana.json')));
  assert.ok(existsSync(join(out, 'v1/chains/unspecified.json')));
  const ds = JSON.parse(readFileSync(join(out, 'v1/dataset.json'), 'utf8'));
  assert.equal(ds['@type'], 'Dataset');
  assert.match(readFileSync(join(out, 'v1/export/tokens.csv'), 'utf8'), /^slug,name/);
  assert.ok(existsSync(join(out, 'v1/schema/token.json')));
  const bj = JSON.parse(readFileSync(join(out, 'v1/badge/bonk.json'), 'utf8'));
  assert.equal(bj.schemaVersion, 1);
  assert.match(bj.message, /CLEAR/);
  const svg = readFileSync(join(out, 'v1/badge/bonk.svg'), 'utf8');
  assert.match(svg, /Scanned on memecoin.markets/);
  assert.match(svg, /CLEAR 100/);
  const rugs = JSON.parse(readFileSync(join(out, 'v1/lists/rugs-24h.json'), 'utf8'));
  assert.equal(rugs.count, 0);
});
