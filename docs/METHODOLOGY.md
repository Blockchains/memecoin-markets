# memecoin.markets methodology

Evidence, not advice. A CLEAR verdict is not a buy signal. Every figure on the JSON API names the upstream source that produced it. Missing values are `null`; we do not invent them.

Machine-readable copy: [`v1/methodology.json`](https://blockchains.github.io/memecoin-markets/v1/methodology.json). Policy id: `policy-v1.1`.

## Verdict

Only **hard** checks can flip the verdict.

- **FAIL** — at least one measured hard check failed.
- **INCOMPLETE** — no hard fail, but at least one hard check could not be measured, and pool liquidity is below the desk bar ($150).
- **DESK_PASS** — no hard fail, some hard checks unmeasured, and liquidity meets the desk bar.
- **CLEAR** — every hard check was measured and passed.

Soft checks (RugCheck noise, metadata mutability, creator history, ownership not renounced, and similar) stay on the row and affect the score. They do not flip the verdict on their own.

## Score (0–100, or null)

Built only from official live-scan checks that have a catalog weight.

- `pass` contributes the full weight, `warn` half, `fail` zero.
- `unknown` checks are excluded from both earned and possible totals.
- `score = round(100 × earned / possible)`.
- `null` if the token has not been scanned, or none of its official checks were measured.

Some tokens also list **derived** checks (liquidity, top-10, mint/freeze) taken from the ranking snapshot already stored in this build. Those rows are marked `derived: true` and **do not enter the score**.

## Checks, weights, rules, sources

| Id | Weight | Hard | Applies | Source | Rule |
|---|---:|:---:|---|---|---|
| mint_authority | 15 | yes | Solana | Solana JSON-RPC | Pass if mint authority is none; fail if set. |
| freeze_authority | 15 | yes | Solana | Solana JSON-RPC | Pass if freeze authority is none; fail if set. |
| permanent_delegate | 15 | yes | Solana | Solana JSON-RPC | Fail if a Token-2022 permanent delegate is set. |
| transferable | 10 | yes | Solana | Solana JSON-RPC | Fail if non-transferable or default-frozen. |
| sell_route | 12 | yes | Solana | Jupiter | Fail if a $50 sale back to SOL has no route; warn if impact > 10%. |
| honeypot | 12 | yes | EVM | honeypot.is + GoPlus | Fail if either source flags a honeypot. |
| owner_powers | 10 | yes | EVM | GoPlus | Fail if hidden owner or ownership take-back is present. |
| liquidity | 10 | yes | all | DexScreener (or Jupiter) | Fail below $150; warn below $10,000. |
| transfer_fee | 8 | yes | Solana | Solana JSON-RPC | Fail if fee > 10%; warn if fee > 0. |
| tax | 8 | yes | EVM | honeypot.is / GoPlus | Fail if buy or sell tax > 10%; warn if > 5%. |
| top10 | 8 | yes | all | Jupiter / GoPlus / GeckoTerminal | Fail if top-10 holders > 80%; warn if > 50%. |
| verified | 6 | yes | EVM | GoPlus | Fail if contract source is unverified. |
| onchain_sim | 6 | no | EVM | honeysim (`eth_call`) | Independent buy→sell simulation. A revert is a warning (may mean no v2 pair). |
| mintable | 6 | no | EVM | GoPlus | Fail if mintable and ownership is not renounced; warn if mintable but renounced. |
| transfer_hook | 4 | no | Solana | Solana JSON-RPC | Warn if a transfer-hook program is set. |
| rugcheck | 4 | no | Solana | RugCheck | Danger-level risks are listed as fail but stay soft. |
| lp_locked | 4 | no | all | RugCheck / GoPlus | Warn if locked/burned LP < 50%. |
| controls | 4 | no | EVM | GoPlus | Warn if blacklist, pause or a tax switch is present. |
| owner | 3 | no | EVM | GoPlus | Pass if ownership is renounced or burned. |
| dev | 3 | no | Solana | Jupiter | Warn on heavy creator holdings or a serial-launcher history. |
| metadata | 2 | no | Solana | GoPlus | Warn if metadata is mutable. |

Source documentation: Solana RPC, [DexScreener](https://docs.dexscreener.com/api/reference), [RugCheck](https://api.rugcheck.xyz/swagger/index.html), [GoPlus](https://docs.gopluslabs.io), [Jupiter](https://dev.jup.ag/docs), [honeypot.is](https://honeypot.is), [GeckoTerminal](https://www.geckoterminal.com/dex-api), [CoinGecko](https://docs.coingecko.com/reference/coins-markets), and our [honeysim](https://github.com/Blockchains/memecoin-markets/blob/main/src/sources/honeysim.js) `eth_call`. No paid APIs.

Each `v1/tokens/<slug>.json` includes a `checks[]` array: `id`, `result`, `evidence`, `source` (URL), `checkedAt`.

## History and rugs-24h

Each ranked token has `v1/history/<slug>.json`: one snapshot per UTC day (price, mcap, liquidity, holders, verdict), carried forward from the previous GitHub Pages deploy. Same-day rebuilds overwrite that day's point. Points older than 90 days are dropped. `verdictChangedAt` is set only when a **previous day's** stored verdict differs from today's. The first day a token appears does not invent a change time.

`v1/lists/rugs-24h.json` lists tokens whose history records a transition **to FAIL** with `verdictChangedAt` in the last 24 hours. It stays empty until at least one such transition is recorded.

## Reports, categories, dataset

The daily report (`v1/reports/latest.json`, Atom feed at `v1/reports/feed.xml`) sums ranked market cap and volume, lists gainers, losers, new launches (from `createdAt`) and new FAIL flags, and shows chain share plus the share of tokens that scanned CLEAR. The 24h market-cap change is **implied** from tokens that have both `mcap` and `ch24h` (`previous ≈ mcap / (1 + ch24h/100)`), and is labelled as such.

Categories (`v1/categories/<id>.json`) use a CoinGecko tag when present. For dog, cat, frog and AI only, a documented name/symbol regular expression may also assign the category. See `v1/categories/index.json` for the rule. Chains (`v1/chains/<chain>.json`) group by the stored `chain` field; missing chain → `unspecified`.

The open dataset (`v1/dataset.json`, CSV at `v1/export/tokens.csv`, schemas at `v1/schema/`) is MIT-licensed. Citation: *Blockchain Lab. memecoin.markets ranked memecoin market and safety dataset.* https://blockchains.github.io/memecoin-markets/v1/dataset.json
