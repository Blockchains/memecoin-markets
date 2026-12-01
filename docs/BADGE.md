# Embeddable safety badge

A small SVG for each ranked token, showing its current memecoin.markets scan verdict (`CLEAR`, `DESK_PASS`, `INCOMPLETE`, `FAIL`, or `UNSCANNED`). Rebuilt with the rankings. Evidence, not advice.

## Embed

Replace `bonk` with the token’s slug from [`v1/tokens/index.json`](https://blockchains.github.io/memecoin-markets/v1/tokens/index.json).

```html
<a href="https://memecoin.markets/token/bonk">
  <img src="https://blockchains.github.io/memecoin-markets/v1/badge/bonk.svg" alt="BONK scanned on memecoin.markets" />
</a>
```

The image is the live verdict. The link goes to the token page on memecoin.markets (`https://memecoin.markets/token/<slug>`).

Lookup: `https://blockchains.github.io/memecoin-markets/v1/tokens/<slug>.json` includes `badge` and `marketUrl`. Colours: CLEAR green, DESK_PASS lime, INCOMPLETE amber, FAIL red, UNSCANNED grey.
