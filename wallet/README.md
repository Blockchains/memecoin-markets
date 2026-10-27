# memecoin.markets/wallet

Non-custodial Monad (chain 143) wallet: connect, MON/USDC/token balances (direct `balanceOf` with a
second-RPC fallback), PancakeSwap v3 quote + swap, and the monaf.ai **My money** view.

* `src/mona/**` is copied **unchanged** from monaf.ai (mondex `src/mona`). Do not edit it here;
  re-copy from mondex when monaf.ai changes. `App.tsx` and `Desk.tsx` are not copied (router-bound).
* `src/meme/**` is the only memecoin-specific code: the page shell (branding, connect/send plumbing
  adapted from monaf.ai `App.tsx`), the Swap card, and a browser shim for `@tanstack/react-start`.
* Reads go to the public Monad RPC (`rpc.monad.xyz`, fallback `rpc2.monad.xyz`) or the user's wallet.
  No key, no server, no signing outside the user's wallet.

Build (output committed to `web/wallet/`, so the Pages build needs no extra step):

    cd wallet && npm ci && npm run build && npm run typecheck
