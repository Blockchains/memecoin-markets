import { useMemo, useState, type ReactNode } from 'react';

function Section({ id, kicker, title, lede, children }: { id?: string; kicker: string; title: string; lede?: string; children: ReactNode }) {
  return (
    <section id={id} className="min-w-0 scroll-mt-24 rounded-3xl border border-white/10 bg-white/[0.035] p-4">
      <p className="text-[11px] font-medium uppercase tracking-[0.16em] text-zinc-500">{kicker}</p>
      <h2 className="mt-1 text-xl font-semibold tracking-tight text-white">{title}</h2>
      {lede && <p className="mt-2 text-sm leading-6 text-zinc-400">{lede}</p>}
      <div className="mt-4 grid min-w-0 gap-3">{children}</div>
    </section>
  );
}

function Mark({ status }: { status: 'Stopped' | 'Residual' | 'Outside' }) {
  const tone = status === 'Stopped' ? 'bg-emerald-400/15 text-emerald-200' : status === 'Residual' ? 'bg-amber-400/15 text-amber-100' : 'bg-white/10 text-zinc-300';
  return <span className={`inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${tone}`}>{status}</span>;
}

const CLASSES: { name: string; happened: string; here: string; left: string }[] = [
  {
    name: 'Reentrancy, The DAO, 2016',
    happened: 'A withdraw call sent ETH before it wrote the balance down. The receiver called back in and withdrew again. About 3.6 million ETH moved.',
    here: 'The desk never writes its own vault. Swaps pay the vault, then the receipt is waited on. A second close of the same fill is refused while the first is in flight.',
    left: 'The vault bytecode itself is not re-audited on this page. A bug inside that contract is outside the app checks.',
  },
  {
    name: 'Uninitialised wallet and a killed library, Parity, 2017',
    happened: 'One wallet was left uninitialised, so anyone could become its owner. A second bug let a library be destroyed, freezing funds in every wallet that pointed at it.',
    here: 'A cached vault address is ignored unless the contract says this wallet is the owner and this browser is the agent. The desk key cannot call an arbitrary contract.',
    left: 'The factory that deploys the vault is trusted. This page does not re-verify its bytecode.',
  },
  {
    name: 'Integer overflow, batchOverflow, 2018',
    happened: 'A token transfer multiplied amount by balance and wrapped past the type limit, minting a huge balance from a tiny input.',
    here: 'Trade sizes are bigints. A zero output, a zero minimum, and a minimum that does not match the swap are refused before signing.',
    left: 'A malicious token with its own overflow is not in the trade set. Only the known WETH, WBTC, cbBTC and WMON addresses are allowed in a desk swap.',
  },
  {
    name: 'Hot wallet theft',
    happened: 'Exchanges kept withdrawal keys online. One server breach emptied the hot wallet. The pattern repeats from Mt. Gox onward.',
    here: 'The private key is never shown and never leaves the signer. At rest it is sealed, so storage is not a usable key. The only bare MON it can sign goes to the vault owner, read from the contract. It cannot withdraw the vault.',
    left: 'This is still a hot key. Script that replaces this page can still ask it to sign. The vault contract, not the page, is what stops a withdrawal.',
  },
  {
    name: 'Unlimited token approval',
    happened: 'Wallets approved a router for the maximum uint256. A later bug or a malicious spender could pull every token, not just the trade.',
    here: 'A wallet sell approves only the quantity of that sell. A vault sell approves no more than the swap amount, and only the known router.',
    left: 'An approval already sitting on the router from an older session is not revoked by this page.',
  },
  {
    name: 'Approval front-run',
    happened: 'Changing an allowance from 10 to 5 could be front-run: the spender pulled 10, then the new allowance of 5 let them pull 5 more.',
    here: 'The desk does not edit an existing allowance. It approves the exact size when the allowance is short.',
    left: 'A token that does not follow the usual approve semantics is not used here.',
  },
  {
    name: 'Oracle and flash-loan price manipulation',
    happened: 'bZx, Harvest, Mango and others priced a position from a pool the attacker could move inside one transaction, then borrowed against the fake price.',
    here: 'A fill price is an on-chain quote, then a second node must agree within 2%. The minimum is built from the lower quote. The tape does not settle the trade.',
    left: 'Both nodes can be wrong together. A thin pool can still move inside the 2% band. Social and exchange prints are signals, not prices.',
  },
  {
    name: 'Sandwich and missing slippage',
    happened: 'A swap with a zero minimum, or no deadline, can be surrounded. The attacker buys first, the victim pays the worse price, the attacker sells.',
    here: 'A desk swap with a zero minimum is not signed. The recipient must be the vault. Two nodes must agree before that minimum is set.',
    left: 'One percent of room remains inside the band. There is no private mempool. A delayed transaction can still land later if the price is still inside the minimum.',
  },
  {
    name: 'msg.value reused inside a multicall',
    happened: 'Some routers counted the same attached MON twice when two calls in one multicall both read msg.value. The caller was over-credited.',
    here: 'The desk swap is one exactInputSingle, not a multicall. A buy must attach exactly the swap size. A sell must attach zero.',
    left: 'Wallet-direct MON sells still use the router multicall to unwrap. That path pays the connected wallet, not the vault, and the minimum is still required.',
  },
  {
    name: 'Delegatecall and an open target',
    happened: 'A contract that delegatecalls a user-supplied address runs the attacker code in its own storage. That is a common drain.',
    here: 'The desk may call only the Pancake router for a swap, or WMON for an unwrap. Any other target is refused before the key signs.',
    left: 'This is an app check. A stolen key used outside the app is limited by the vault contract, which is a separate line of defence.',
  },
  {
    name: 'Missing access control on withdraw',
    happened: 'Functions named withdraw, emergencyWithdraw or sweep were left public. The first caller took the balance.',
    here: 'The desk key is rejected for withdraw, withdrawToken, emergencyWithdrawAll and transfer. Tests cover those selectors. Only the creator release path builds them, and it pays the creator.',
    left: 'The creator wallet can still be phished into signing a release. The app cannot stop a signature the wallet shows the user.',
  },
  {
    name: 'Bridge and trusted-relayer theft',
    happened: 'Wormhole, Ronin, Nomad and Poly failed in different ways: a signature check, a compromised validator set, a trusted root, an unbounded message. The pattern is a second system that can mint on the far side.',
    here: 'This desk does not bridge. It does not mint. A swap stays on Monad, and the output address is the vault.',
    left: 'MON itself can arrive from a bridge. This app does not inspect that origin.',
  },
  {
    name: 'Frontend hijack, Badger, 2021',
    happened: 'The website was altered so users signed approvals to an attacker. The contracts were fine. The page was not.',
    here: 'A changed vault address in local storage is dropped unless owner and agent match. The key is also kept in the session and in IndexedDB, and a damaged copy does not overwrite a good one.',
    left: 'If the real site or a dependency is replaced, those checks are replaced with it. Host the page, pin the dependency, and treat a surprise wallet prompt as hostile.',
  },
  {
    name: 'Permit and blind-signature phishing',
    happened: 'Users signed permit, Permit2 or eth_sign payloads that looked like a login and were a transfer. No gas was needed from the victim.',
    here: 'The desk key does not sign permits. It signs one vault call, one deposit, or one profit transfer to the owner. The payload is decoded before it is signed.',
    left: 'The creator wallet can still be asked to sign a permit by any site. That is the wallet’s prompt, not this key.',
  },
  {
    name: 'Signature replay',
    happened: 'A signature without a chain id, nonce or deadline was reused on another chain or another contract.',
    here: 'Each desk trade is an EIP-1559 transaction with chain id 143 and a fresh request id. A used id is rejected by the vault.',
    left: 'The request id has 6 random bytes. A collision retries. It does not replay.',
  },
  {
    name: 'ERC-4626 inflation',
    happened: 'A vault with no shares was donated a huge asset balance, so the next depositor’s shares rounded to zero and the donor took the deposit.',
    here: 'Velocity does not mint shares. It swaps into WETH, WBTC or cbBTC and holds them in the vault.',
    left: 'aprMON and other staking tokens elsewhere in the app are external contracts. Their share math is not this desk.',
  },
  {
    name: 'Read-only reentrancy',
    happened: 'A view read a pool mid-callback, before reserves were updated, and a second protocol trusted that view.',
    here: 'The desk does not lend against a view. A quote is checked, then the swap itself enforces the minimum.',
    left: 'A quote and the later block can differ. Disagreement above 2%, or a revert in simulation, sends nothing.',
  },
  {
    name: 'Proxy admin and uninitialised implementation',
    happened: 'An implementation left initialise public, or the admin slot was taken. The new admin upgraded the proxy and drained it.',
    here: 'The desk does not upgrade contracts and does not call initialise.',
    left: 'If the vault factory were upgraded by its own admin, this app would be talking to new code. That admin is not this user.',
  },
  {
    name: 'Supply-chain compromise',
    happened: 'event-stream, ua-parser-js and the Ledger Connect Kit were poisoned. The page users loaded was not the page the authors shipped.',
    here: 'The fund checks live in the client that is shipped. A poisoned dependency can remove them. There is no second, on-phone verifier.',
    left: 'Lock the install, read the diff, and do not treat this page as a substitute for that.',
  },
  {
    name: 'Malicious or eclipsed RPC',
    happened: 'A wallet pointed at one node. The node lied about balances, simulation, or chain id. Users signed against a fake state.',
    here: 'Reads hedge across six endpoints. One slow node does not hold the desk. A quote must match a second host within 2%. A failed simulation is not replaced with a guessed gas limit.',
    left: 'Two colluding nodes can still agree on a lie. Display reads may show the last good answer for ten minutes. A send does not use that cache.',
  },
  {
    name: 'Stuck nonce and dropped transaction',
    happened: 'A wallet incremented its nonce, the transaction vanished, and every later transaction waited forever. The account looked frozen.',
    here: 'If the local nonce is more than one ahead of the pending count, the desk resyncs. A send that never returns stops blocking the lane after 25 seconds.',
    left: 'A transaction that is still in the mempool is left one ahead on purpose, so a replacement is not fired on top of it.',
  },
  {
    name: 'Double execution',
    happened: 'A timeout was shown as a failure. The user, or a bot, sent the same trade again. Both landed.',
    here: 'While a trade is unconfirmed, a second send is refused. The same close cannot be submitted twice at once. A called card that has already filled leaves the stream.',
    left: 'A second device with the same key is not coordinated. Use one browser for the desk key.',
  },
  {
    name: 'Paused-agent denial of service',
    happened: 'A pause flag made every later call revert. The product looked broken, and a naive retry loop burned gas on Monad, which bills the gas limit.',
    here: 'The desk reads paused() and, if the creator wallet is connected, resumes before the trade. A revert is simulated first, so a failed call is not broadcast.',
    left: 'Resume needs the creator wallet. Without it, the trade is not sent and the MON stays in the vault.',
  },
  {
    name: 'Rate-limit and dependency failure',
    happened: 'One HTTP 429, or one dead endpoint, stalled every read. The app looked down. Users retried into worse state.',
    here: 'A 429 retries once and does not freeze the other calls. The queue is capped. If every endpoint fails, a recent balance read is shown. The shell stays up if one screen throws. A bad script chunk reloads once.',
    left: 'After ten minutes with no live node, reads fail closed. Nothing is sent into that silence.',
  },
  {
    name: 'Off-chain tape treated as a fill',
    happened: 'Bots that trusted a printed price, a tweet, or a candle traded into an empty pool. The print was never the market.',
    here: 'Binance, Coinbase, Stocktwits and the pool tape can show a card. They cannot lower the on-chain minimum. No card trades twice, and a card that does not clear the round trip is not offered.',
    left: 'A card can still be a bad idea inside a pool that is merely thin. The minimum protects the fill, not the decision.',
  },
  {
    name: 'Local storage as authority',
    happened: 'Apps trusted a position list or a vault address kept on the device. Another script on the origin rewrote it and the app acted.',
    here: 'Fills are clipped to the tokens the vault actually holds. A top-up is paid only to the on-chain executor, and only when this browser holds that key and the connected wallet is the owner.',
    left: 'Script running on this origin can still call the key directly. Storage checks do not survive a hostile page.',
  },
  {
    name: 'Gas griefing on Monad',
    happened: 'A reverted transaction was still billed for the full gas limit. Retry loops became the loss.',
    here: 'The desk simulates, and a transport failure does not skip that step. A paused or reverting close is not broadcast. The gas float is a small balance on the key, separate from the trade size.',
    left: 'A trade that simulates cleanly and reverts in a later block still pays gas. That is the chain.',
  },
  {
    name: 'Creator impersonation and address poisoning',
    happened: 'A lookalike address was placed next to a real one. The release went to the lookalike.',
    here: 'Release pays the owner the vault already stores. The user does not type a destination for a velocity return.',
    left: 'A wallet prompt that asks for a new recipient is not this return. Reject it.',
  },
  {
    name: 'Chain halt, reorg, and a lying explorer',
    happened: 'The chain stopped, a short reorg replaced a receipt, or an explorer showed a transaction that was not on the canonical chain.',
    here: 'The desk waits for a successful receipt. A timeout is reported as still landing, not as a failure and not as a success.',
    left: 'This app cannot keep Monad producing blocks. A deep reorg after a receipt is a chain event, not something the page can undo.',
  },
];

type Mark = 'Stopped' | 'Residual' | 'Outside';
const CATALOG: { area: string; items: { name: string; status: Mark; note: string }[] }[] = [
  {
    area: 'Chain and consensus',
    items: [
      { name: 'Majority hash or stake', status: 'Outside', note: 'A majority of Monad validators can reorder or halt the chain. This client cannot outvote them.' },
      { name: 'Short reorg', status: 'Residual', note: 'The desk waits for a successful receipt. A deep reorg after that receipt is a chain event.' },
      { name: 'Chain split and replay', status: 'Stopped', note: 'Every desk transaction is EIP-1559 and carries the Monad chain id. A node reporting another id is refused.' },
      { name: 'Eclipse of one node', status: 'Residual', note: 'Reads hedge, and a quote needs a second host. Two eclipsed hosts can still agree.' },
      { name: 'Selfish mining and time skew', status: 'Outside', note: 'Block production is the validator set. The desk does not choose timestamps or parents.' },
      { name: 'Censorship', status: 'Outside', note: 'A builder can delay a transaction. The desk can resend. It cannot force inclusion.' },
      { name: 'Chain halt', status: 'Outside', note: 'If Monad stops producing blocks, sends wait. The last good read can be shown. Nothing is invented.' },
      { name: 'Finality gadget failure', status: 'Outside', note: 'This client treats a receipt as the chain’s answer. It does not run its own consensus.' },
    ],
  },
  {
    area: 'Smart-contract classes',
    items: [
      { name: 'Reentrancy', status: 'Residual', note: 'The client does not callback into itself. The vault bytecode is a separate contract and is not re-proven here.' },
      { name: 'Cross-function and cross-contract reentrancy', status: 'Residual', note: 'Same bound. A second protocol reading this vault mid-call is not part of this desk.' },
      { name: 'Read-only reentrancy', status: 'Stopped', note: 'The desk does not lend against a view. The swap enforces its own minimum.' },
      { name: 'Integer overflow and underflow', status: 'Stopped', note: 'Sizes are bigints. A zero output or a zero minimum is not signed.' },
      { name: 'Precision loss and rounding', status: 'Residual', note: 'The minimum uses integer math. A one-wei remainder cannot become a zero floor, because a zero floor is refused.' },
      { name: 'Unchecked call return', status: 'Residual', note: 'The client waits for a receipt whose status is success. A token that returns false instead of reverting is not in the known set.' },
      { name: 'Delegatecall to attacker code', status: 'Stopped', note: 'The agent may call only the known router or WMON. Any other target is refused before signing.' },
      { name: 'tx.origin authentication', status: 'Outside', note: 'This client does not use tx.origin. It also cannot stop another contract that does.' },
      { name: 'Unprotected selfdestruct', status: 'Outside', note: 'The desk has no destruct path. A destruct in the vault or the router is their code.' },
      { name: 'Public withdraw', status: 'Stopped', note: 'Withdraw, withdrawToken, emergencyWithdrawAll and transfer are rejected for the agent key.' },
      { name: 'tx from the wrong role', status: 'Stopped', note: 'The vault must name this key as agent and this wallet as owner, or the address is dropped.' },
      { name: 'Uninitialised proxy or wallet', status: 'Residual', note: 'A cached address that does not expose the expected owner and agent is ignored. The factory’s own initialiser is not re-audited here.' },
      { name: 'Storage collision on upgrade', status: 'Outside', note: 'This client does not upgrade contracts. An admin upgrade of the factory is outside the desk.' },
      { name: 'Missing implementation initialiser', status: 'Outside', note: 'The desk never calls initialise.' },
      { name: 'Selector clash', status: 'Stopped', note: 'The payload is decoded by name. A selector the decoder does not know is not signed.' },
      { name: 'Metamorphic CREATE2', status: 'Residual', note: 'The router and token addresses are pinned. If code at a pinned address changed, the pin would be wrong. The client does not re-hash bytecode each send.' },
      { name: 'Weak on-chain randomness', status: 'Stopped', note: 'Trade ids come from the browser CSPRNG. Blockhash, timestamp and Math.random are not used. If the CSPRNG is missing, nothing is sent.' },
      { name: 'Timestamp dependence', status: 'Residual', note: 'Hold time uses the device clock to decide when to try an exit. The swap itself does not key off the block timestamp.' },
      { name: 'Denial of service by revert', status: 'Stopped', note: 'A reverting simulation is not broadcast. One paused agent is resumed or skipped, not looped into a gas burn.' },
      { name: 'Denial of service by gas', status: 'Residual', note: 'Monad bills the gas limit. A trade that simulates and then reverts in a later block still pays. The trade size does not sit on the key.' },
      { name: 'Unexpected ETH or MON sent in', status: 'Stopped', note: 'A sell attaches no MON. A buy attaches exactly the swap size. A bare value with no call is rejected.' },
      { name: 'msg.value counted twice', status: 'Stopped', note: 'The desk swap is one call, not a multicall that rereads the value.' },
      { name: 'Signature malleability', status: 'Outside', note: 'The desk sends transactions, not raw ECDSA approvals. Transaction uniqueness is the nonce and the chain id.' },
      { name: 'Missing replay protection', status: 'Stopped', note: 'Chain id, nonce, and a fresh vault request id. A used request id is rejected by the vault.' },
      { name: 'Front-running a sensitive function', status: 'Residual', note: 'The mempool can see a swap. The minimum bounds the price. There is no private relay.' },
      { name: 'Commit-reveal skipped', status: 'Outside', note: 'The desk does not run a sealed-bid auction.' },
      { name: 'Short-address and ABI padding tricks', status: 'Stopped', note: 'Calldata is ABI-encoded, not concatenated by hand. A decoded argument that is the wrong width fails the decoder.' },
      { name: 'Default or wrong visibility', status: 'Outside', note: 'Visibility is a property of the contracts. The client only sends the functions it has decoded.' },
      { name: 'Constructor vs initialiser confusion', status: 'Outside', note: 'The client does not deploy the vault implementation. It asks the factory.' },
      { name: 'Shadowed state and inherited storage', status: 'Outside', note: 'That is the compiler’s layout. This client reads named view functions.' },
      { name: 'Outdated compiler and known bytecode bugs', status: 'Outside', note: 'The vault and the router were not compiled in this repository.' },
      { name: 'Floating point in money math', status: 'Stopped', note: 'Quotes, minimums and balances stay in integers. A display number is never what gets signed.' },
    ],
  },
  {
    area: 'Tokens, pools and DeFi',
    items: [
      { name: 'Unlimited approval', status: 'Stopped', note: 'A wallet sell approves the exact quantity. A vault sell cannot approve more than the swap.' },
      { name: 'Approval front-run', status: 'Stopped', note: 'The desk does not lower an existing allowance. It approves the size only when the allowance is short.' },
      { name: 'Permit and Permit2 phishing', status: 'Stopped', note: 'The agent key does not sign permits. The creator wallet still can, in some other app.' },
      { name: 'setApprovalForAll on a collection', status: 'Outside', note: 'The desk does not trade NFTs.' },
      { name: 'Fee-on-transfer and rebasing tokens', status: 'Stopped', note: 'Only the pinned WETH, WBTC, cbBTC and WMON addresses are allowed in a desk swap.' },
      { name: 'Honeypot, blacklist, or a 100% sell tax', status: 'Residual', note: 'A pinned token could still add a tax later. The minimum then makes the sell revert rather than fill at zero. The position can be stuck until the creator releases it.' },
      { name: 'Hidden mint and a pausable token', status: 'Residual', note: 'A token admin can mint or freeze. The desk cannot veto the token contract.' },
      { name: 'Fake token with a familiar ticker', status: 'Stopped', note: 'Tickers are not trusted. The address has to be the pinned one.' },
      { name: 'ERC-777 callback reentrancy', status: 'Outside', note: 'The known tokens are not ERC-777. A callback token is not on the list.' },
      { name: 'ERC-4626 inflation and the first depositor', status: 'Outside', note: 'Velocity does not mint vault shares. aprMON elsewhere in the app is an external contract.' },
      { name: 'Donation attack on a share price', status: 'Outside', note: 'The desk accounts a token balance, not a share price.' },
      { name: 'Oracle manipulation', status: 'Residual', note: 'Two nodes must agree within 2%, and the lower quote sets the minimum. A move inside that band, or two lying nodes, still passes.' },
      { name: 'Spot price used as an oracle', status: 'Stopped', note: 'The tape is not the fill. The fill is the router quote.' },
      { name: 'Flash-loan amplification', status: 'Residual', note: 'A searcher can move the pool inside one block. The minimum is the bound. The desk does not borrow to trade.' },
      { name: 'Sandwich and JIT liquidity', status: 'Residual', note: 'There is no private mempool and no deadline field on the single-call swap. The minimum is the protection, and it is not zero.' },
      { name: 'Missing deadline', status: 'Residual', note: 'A stuck transaction can land later if the price is still inside the minimum. A multicall deadline was not added, because a second hidden call is the worse bug.' },
      { name: 'Zero slippage', status: 'Stopped', note: 'A minimum of zero is refused in the wallet path and in the desk payload.' },
      { name: 'Liquidity rug', status: 'Residual', note: 'If the pool is pulled, the quote fails or the minimum reverts. Funds already in the pool’s pair are the pool’s risk, not a desk balance.' },
      { name: 'Governance flash loan', status: 'Outside', note: 'The desk does not vote and does not hold a governance token as a control.' },
      { name: 'Liquidation and bad debt', status: 'Outside', note: 'The desk does not lend, borrow, or lever.' },
      { name: 'Interest-rate and funding manipulation', status: 'Outside', note: 'There is no money-market position on this path.' },
      { name: 'Impermanent loss misread as a bug', status: 'Residual', note: 'A pool move can lose value inside the minimum. That is the trade, and the page does not call it a yield.' },
      { name: 'MEV rebate and builder payment', status: 'Outside', note: 'The desk does not pay a builder directly. The priority fee is 2 gwei.' },
    ],
  },
  {
    area: 'Bridges, messages and admins',
    items: [
      { name: 'Faulty signature check on a bridge', status: 'Outside', note: 'The desk does not verify or send bridge messages.' },
      { name: 'Validator or relayer compromise', status: 'Outside', note: 'No bridge set is trusted here. MON that arrived from a bridge is just MON.' },
      { name: 'Uninitialised message root', status: 'Outside', note: 'The desk stores no merkle root.' },
      { name: 'Replay of a cross-chain message', status: 'Outside', note: 'There is no inbound message executor.' },
      { name: 'Unlimited mint on the far side', status: 'Outside', note: 'The desk does not mint.' },
      { name: 'Admin key or upgrade rug', status: 'Residual', note: 'The factory and the router have their own admins. This user is not those admins, and cannot stop them.' },
      { name: 'Timelock bypass', status: 'Outside', note: 'The desk has no timelock. It also has no upgrade button.' },
      { name: 'Multisig threshold social-engineered', status: 'Residual', note: 'The creator is a single wallet. If that wallet signs a release, the vault obeys. There is no second signer.' },
    ],
  },
  {
    area: 'Wallets, phishing and the supply chain',
    items: [
      { name: 'Hot wallet theft', status: 'Residual', note: 'The agent key cannot release, but it is online. Script on this origin can read it.' },
      { name: 'Seed phrase and clipboard theft', status: 'Outside', note: 'This app does not ask for a seed and does not render the agent key.' },
      { name: 'Malicious extension or drainer', status: 'Residual', note: 'An extension that can open the creator wallet can ask that wallet to sign. The desk cannot veto the wallet UI.' },
      { name: 'Blind signing and eth_sign', status: 'Stopped', note: 'The agent signs one decoded transaction. It does not sign an opaque hash as a login.' },
      { name: 'Ice phishing and a lookalike verify', status: 'Residual', note: 'Return pays the owner already stored on the vault. A prompt that names a new recipient is not this return.' },
      { name: 'Address poisoning', status: 'Stopped', note: 'The user does not paste a destination for a velocity return.' },
      { name: 'Wrong network', status: 'Stopped', note: 'The node’s chain id must match the network the desk was built for.' },
      { name: 'Lying RPC on balance or fee', status: 'Residual', note: 'Quotes need two hosts. A base fee above 1,000 gwei is ignored. Two hosts can still lie together. A display read can be ten minutes old and is never used to send.' },
      { name: 'Frontend hijack and DNS', status: 'Residual', note: 'If the shipped page is replaced, the checks are replaced with it. A surprise prompt is the tell.' },
      { name: 'XSS on this origin', status: 'Residual', note: 'Storage checks and payload checks do not survive hostile script. That is the hot-key bound.' },
      { name: 'Poisoned dependency', status: 'Residual', note: 'A bad package can delete these checks. Pin the install and read the diff. This page is not that pin.' },
      { name: 'Malicious wallet deep link', status: 'Residual', note: 'Links open the wallet the user picks, aimed at this origin. A wallet that lies about the origin is the wallet.' },
      { name: 'SIM swap and custodial recovery', status: 'Outside', note: 'There is no custodian and no phone-number recovery. Losing the creator wallet loses the release path.' },
      { name: 'Exchange insolvency', status: 'Outside', note: 'Balances here are on-chain reads, not an IOU from a venue.' },
    ],
  },
  {
    area: 'Agents and automation',
    items: [
      { name: 'Overprivileged agent', status: 'Stopped', note: 'The key’s allowlist is deposit, one swap shape, and one unwrap. Release selectors throw.' },
      { name: 'Confused deputy', status: 'Stopped', note: 'A caller cannot aim the key at a contract that is not the bound vault, even if the selector looks allowed.' },
      { name: 'Prompt or tape injection', status: 'Stopped', note: 'A card, a tweet, or a candle cannot set the recipient, the token, or the minimum. Those come from the quote and the allowlist.' },
      { name: 'Tool output trusted as a price', status: 'Stopped', note: 'The off-chain tape can show a card. It is not the number in the signed minimum.' },
      { name: 'Missing human confirmation on release', status: 'Stopped', note: 'Release is the creator wallet, not the agent. The agent cannot invent an owner.' },
      { name: 'Infinite retry spending gas', status: 'Stopped', note: 'A failed simulation is not retried onto the chain. A second tap during an unconfirmed send is refused.' },
      { name: 'Double execution', status: 'Stopped', note: 'One close at a time per fill. An unconfirmed trade blocks the next send.' },
      { name: 'Stuck nonce', status: 'Stopped', note: 'A local nonce more than one ahead of pending is resynced. A hung send stops blocking the lane after 25 seconds.' },
      { name: 'Paused agent as a trap', status: 'Stopped', note: 'Pause is read first. Without the creator’s resume, nothing is sent and the MON stays put.' },
      { name: 'Shared key across tabs', status: 'Residual', note: 'Two tabs can share the stored key. They are not a lock across devices. Use one browser.' },
      { name: 'Memory poisoning of a stored vault', status: 'Stopped', note: 'The saved address is re-read from the chain against owner and agent before a send.' },
      { name: 'Agent changes policy or owner', status: 'Stopped', note: 'Those calls are not in the allowlist. The key cannot retarget the release.' },
      { name: 'Goal hijack by a hostile instruction', status: 'Residual', note: 'The desk will still enter a card the rules allow. The rules can be a bad trade inside the minimum. They cannot be a withdrawal.' },
      { name: 'Key displayed or copied by the UI', status: 'Stopped', note: 'The agent key is not rendered. Losing the creator wallet is still losing the release path.' },
      { name: 'Clock skew triggering exits', status: 'Residual', note: 'The hold timer uses the device clock. A wrong clock can ask for an exit early. The exit still needs a live quote and a minimum.' },
    ],
  },
  {
    area: 'Operations',
    items: [
      { name: 'No monitoring', status: 'Residual', note: 'A failed send is written on the card. There is no separate pager. The creator still has the release.' },
      { name: 'Single operator', status: 'Residual', note: 'One creator wallet. There is no second approver and no timelock on return.' },
      { name: 'Backup that overwrites a good key', status: 'Stopped', note: 'Three copies. The session wins if the local copy changes. A newly generated key cannot clobber a backup that is still there.' },
      { name: 'Dependency not pinned in this page', status: 'Residual', note: 'The record tells you to pin it. The record is not the pin.' },
      { name: 'Incident response that moves funds to a new owner', status: 'Outside', note: 'There is no migration key. A suspected compromise is handled by the creator releasing, then stopping use of the browser.' },
      { name: 'Logging the key or the signed raw transaction', status: 'Stopped', note: 'The key is not written to the tape, the card, or the audit page.' },
    ],
  },
];

const FINDINGS: { n: string; title: string; status: Mark; so: string; detail: string }[] = [
  { n: '01', title: 'The agent key is online', status: 'Residual', so: 'Script on this site can read it. It still cannot release the MON.', detail: 'The key exists so a called card can trade without a second prompt. It may only deposit, swap back into its own vault, or unwrap WMON that vault already holds. Withdraw, transfer, and a bare send are refused before signing. A stolen key used outside this page can still choose a weak minimum. The creator wallet is the only release.' },
  { n: '02', title: 'A searcher can move the price inside 2%', status: 'Residual', so: 'The minimum stops a zero fill. It does not stop a worse fill inside the band.', detail: 'There is no private mempool. A single-call swap has no separate deadline, because a hidden second call would be the worse bug. Two hosts must agree within 2%, and the lower quote sets the floor. A move inside that band can be taken.' },
  { n: '03', title: 'Two nodes can lie together', status: 'Residual', so: 'One lying node is not enough. Two are.', detail: 'Reads hedge across six endpoints. A quote is checked on a second host. A base fee above 1,000 gwei is ignored, and the tip stays 2 gwei. If both hosts are wrong, the desk believes them. A display balance can be ten minutes old and is never what gets signed.' },
  { n: '04', title: 'One creator wallet', status: 'Residual', so: 'Whoever can sign as the creator can take the MON back. There is no second signer.', detail: 'Return pays the owner already stored on the vault. The user does not type a destination. There is no timelock. Phishing that creator wallet is the release path. The agent cannot invent a new owner.' },
  { n: '05', title: 'The vault and the router are trusted code', status: 'Outside', so: 'This page checks the client. It does not re-prove their bytecode.', detail: 'The factory, the vault, the Pancake router, WMON, and the pinned tokens are assumed to be the contracts at those addresses. An admin upgrade, a token tax added later, or a bug in that bytecode is outside this record. The client’s containment is that the agent still cannot call withdraw.' },
  { n: '06', title: 'A card can be a bad trade', status: 'Residual', so: 'The rules can refuse a thin pool. They cannot refuse a bad idea that clears them.', detail: 'The tape can show a card. It cannot set the token, the recipient, or the minimum. No control here is a promise of profit. A loss inside the minimum is a fill, not a bug.' },
];

const SIGN: { t: string; d: string }[] = [
  { t: 'Right vault', d: 'The address names this browser as agent and this wallet as owner. A saved address that fails that read is deleted.' },
  { t: 'Right call', d: 'Only the known router, or WMON to unwrap. The swap pays the vault. The tokens are the pinned ones.' },
  { t: 'Right minimum', d: 'Above zero, and the same number in the swap and in the vault guard. A buy attaches exactly that size. A sell attaches none.' },
  { t: 'Right price', d: 'Two hosts, within 2%. The floor is the lower quote. An empty quote sends nothing.' },
  { t: 'Right chain', d: 'The node’s chain id must be the Monad network this desk was built for. Simulation must answer. A guessed gas limit is not used.' },
  { t: 'Right pace', d: 'One trade at a time. The same close cannot be sent twice. A nonce more than one ahead of the chain is resynced. A paused agent is resumed by the creator, or skipped.' },
];

const PATH = [
  { t: 'Creator wallet', d: 'Owns the vault. The only key that can release.' },
  { t: 'Vault', d: 'Holds the MON and the position. Deleting the site does not delete it.' },
  { t: 'Agent key', d: 'Can swap back into that vault. Cannot withdraw.' },
  { t: 'Return', d: 'Pays the owner the vault already stores. No address is typed.' },
];

function Group({ area, items }: { area: string; items: { name: string; status: Mark; note: string }[] }) {
  const stopped = items.filter(i => i.status === 'Stopped').length;
  return (
    <details className="min-w-0 rounded-2xl border border-white/10 bg-black/25 p-3">
      <summary className="min-h-11 cursor-pointer text-sm font-semibold text-white">
        {area}
        <span className="mt-0.5 block text-[11px] font-normal text-zinc-500">{stopped} stopped · {items.length - stopped} residual or outside · {items.length} in view</span>
      </summary>
      <ul className="mt-1 grid">
        {items.map(i => (
          <li key={i.name} className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-1 border-t border-white/5 py-3">
            <Mark status={i.status} />
            <p className="text-[13px] font-medium leading-5 text-zinc-100">{i.name}</p>
            <p className="col-start-2 text-[12px] leading-5 text-zinc-400">{i.note}</p>
          </li>
        ))}
      </ul>
    </details>
  );
}

export default function SecurityAudit() {
  const [mark, setMark] = useState<Mark | 'All'>('All');
  const [q, setQ] = useState('');
  const flat = useMemo(() => CATALOG.flatMap(g => g.items), []);
  const counts = {
    Stopped: flat.filter(i => i.status === 'Stopped').length,
    Residual: flat.filter(i => i.status === 'Residual').length,
    Outside: flat.filter(i => i.status === 'Outside').length,
  };
  const query = q.trim().toLowerCase();
  const groups = CATALOG.map(g => ({
    area: g.area,
    items: g.items.filter(i => (mark === 'All' || i.status === mark) && (!query || `${i.name} ${i.note}`.toLowerCase().includes(query))),
  })).filter(g => g.items.length);
  const jumps = [
    ['#findings', 'Findings'],
    ['#path', 'Custody'],
    ['#sign', 'A send'],
    ['#cases', 'Case file'],
    ['#catalogue', 'Catalogue'],
  ] as const;

  return (
    <div className="mx-auto grid w-full min-w-0 max-w-3xl gap-4 pb-10" data-testid="security-audit">
      <header className="min-w-0 rounded-3xl border border-white/10 bg-white/[0.04] p-4">
        <p className="text-[11px] font-medium uppercase tracking-[0.16em] text-zinc-500">MONAF · Engineering record · 24 October 2026</p>
        <h1 className="mt-2 text-[1.65rem] font-semibold leading-tight tracking-tight text-white">Security audit</h1>
        <p className="mt-3 text-base leading-7 text-zinc-200">The agent can trade. It cannot take the MON out. Anything this page cannot prove, it does not sign.</p>
        <p className="mt-3 text-sm leading-6 text-zinc-400">This is the record of the velocity desk in this build. It is not a third-party audit, a formal proof, or a promise of profit. A loss inside the minimum is a fill.</p>
        <div className="mt-4 grid grid-cols-3 gap-2">
          {(['Stopped', 'Residual', 'Outside'] as const).map(s => (
            <button key={s} type="button" onClick={() => { setMark(s); document.getElementById('catalogue')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }} className="min-w-0 rounded-2xl border border-white/10 bg-black/30 px-2 py-3 text-center">
              <span className="block font-mono text-2xl font-semibold tabular-nums text-white">{counts[s]}</span>
              <span className="mt-1 block"><Mark status={s} /></span>
            </button>
          ))}
        </div>
        <nav className="mt-4 flex flex-wrap gap-2" aria-label="On this page">
          {jumps.map(([href, label]) => <a key={href} href={href} className="inline-flex min-h-9 items-center rounded-full border border-white/10 px-3 text-xs text-zinc-300">{label}</a>)}
        </nav>
      </header>

      <Section id="findings" kicker="Read this first" title="Six things that still matter" lede="Everything else on this page is the map. These are the bounds a reader should leave with.">
        <ol className="grid gap-3">
          {FINDINGS.map(f => (
            <li key={f.n} className="min-w-0 rounded-2xl border border-white/10 bg-black/25 p-3">
              <div className="flex items-start justify-between gap-3">
                <p className="font-mono text-[11px] text-zinc-500">{f.n}</p>
                <Mark status={f.status} />
              </div>
              <h3 className="mt-1 text-base font-semibold text-white">{f.title}</h3>
              <p className="mt-1 text-sm leading-6 text-zinc-200">{f.so}</p>
              <p className="mt-2 text-[13px] leading-5 text-zinc-400">{f.detail}</p>
            </li>
          ))}
        </ol>
      </Section>

      <Section id="path" kicker="Custody" title="Where the MON sits" lede="Deleting the site does not delete the vault. The agent is a trader, not an owner.">
        <ol className="grid gap-2">
          {PATH.map((s, i) => (
            <li key={s.t} className="grid grid-cols-[2rem_minmax(0,1fr)] gap-3 rounded-2xl bg-black/25 px-3 py-3">
              <span className="grid h-8 w-8 place-items-center rounded-full bg-white/10 font-mono text-xs text-zinc-200">{i + 1}</span>
              <span className="min-w-0"><span className="block text-sm font-semibold text-white">{s.t}</span><span className="mt-0.5 block text-[13px] leading-5 text-zinc-400">{s.d}</span></span>
            </li>
          ))}
        </ol>
        <p className="text-[13px] leading-5 text-zinc-400">The key is kept in three places. If the local copy is damaged, the session copy is kept. A new key is created only when all three are empty, and it cannot overwrite a backup that is still there.</p>
      </Section>

      <Section id="sign" kicker="A send" title="What has to be true before a signature" lede="Miss one of these and the desk does not sign. A guessed gas limit, a zero minimum, and a wrong chain id are all misses.">
        <ul className="grid gap-2">
          {SIGN.map(s => (
            <li key={s.t} className="min-w-0 rounded-2xl border border-white/10 px-3 py-3">
              <p className="text-sm font-semibold text-white">{s.t}</p>
              <p className="mt-1 text-[13px] leading-5 text-zinc-400">{s.d}</p>
            </li>
          ))}
        </ul>
      </Section>

      <Section id="live" kicker="When something is down" title="The desk stays up. The send does not bluff." lede="A slow node, a rate limit, a dead tape, or a broken screen must not look like a filled trade.">
        <ul className="grid gap-2 text-[13px] leading-5 text-zinc-300">
          <li className="rounded-2xl bg-black/25 px-3 py-3"><span className="text-white">Nodes. </span>The first endpoint is used at once. If it is silent, the next starts. One rate limit does not freeze the others. Six endpoints. A broadcast is raced. The first acceptance wins.</li>
          <li className="rounded-2xl bg-black/25 px-3 py-3"><span className="text-white">Stale reads. </span>A balance can be shown from the last good answer for ten minutes. Sending does not use that cache.</li>
          <li className="rounded-2xl bg-black/25 px-3 py-3"><span className="text-white">Feeds. </span>If the tape fails, the last tape stays, including after a reload. A card still cannot set the price that is signed.</li>
          <li className="rounded-2xl bg-black/25 px-3 py-3"><span className="text-white">The page. </span>One screen can throw without taking the header or the bar. A script chunk that fails to load reloads once.</li>
        </ul>
      </Section>

      <Section id="cases" kicker="Case file" title="The incidents that named the class" lede="Open a case for what happened, what this desk does, and what is still true. None of these is a re-run of the original hack.">
        {CLASSES.map(c => (
          <details key={c.name} className="min-w-0 rounded-2xl border border-white/10 bg-black/25 px-3 py-3">
            <summary className="min-h-11 cursor-pointer text-sm font-semibold text-white">{c.name}</summary>
            <dl className="mt-3 grid gap-3 text-[13px] leading-5">
              <div><dt className="text-[11px] uppercase tracking-wide text-zinc-500">What happened</dt><dd className="mt-1 text-zinc-300">{c.happened}</dd></div>
              <div><dt className="text-[11px] uppercase tracking-wide text-emerald-200/80">On this desk</dt><dd className="mt-1 text-zinc-200">{c.here}</dd></div>
              <div><dt className="text-[11px] uppercase tracking-wide text-amber-200/80">Still true</dt><dd className="mt-1 text-zinc-400">{c.left}</dd></div>
            </dl>
          </details>
        ))}
      </Section>

      <Section id="catalogue" kicker="Catalogue" title={`${flat.length} known classes`} lede="Stopped: this client refuses the shape. Residual: the bound is real and incomplete. Outside: the desk has no such surface, or it belongs to the chain, the factory, or the creator wallet.">
        <div className="grid gap-2">
          <input value={q} onChange={e => setQ(e.target.value)} placeholder="Search the catalogue" aria-label="Search the catalogue" className="min-h-11 w-full min-w-0 rounded-2xl border border-white/10 bg-black/40 px-3 text-sm text-white outline-none placeholder:text-zinc-600" />
          <div className="flex flex-wrap gap-2">
            {(['All', 'Stopped', 'Residual', 'Outside'] as const).map(s => (
              <button key={s} type="button" onClick={() => setMark(s)} className={`min-h-9 rounded-full px-3 text-xs font-medium ${mark === s ? 'bg-white text-zinc-950' : 'border border-white/10 text-zinc-300'}`}>{s}{s === 'All' ? ` · ${flat.length}` : ` · ${counts[s]}`}</button>
            ))}
          </div>
        </div>
        {groups.length === 0 && <p className="text-sm text-zinc-400">Nothing in the catalogue matches.</p>}
        {groups.map(g => <Group key={g.area} area={g.area} items={g.items} />)}
      </Section>

      <section className="min-w-0 rounded-3xl border border-white/10 p-4">
        <p className="text-[11px] font-medium uppercase tracking-[0.16em] text-zinc-500">How to keep this honest</p>
        <p className="mt-2 text-sm leading-6 text-zinc-300">A new send path has to pass the same refusals, or this page is wrong and has to change in the same commit. An unknown in a quote, a node, a chain id, or a request id stops the signature. An unknown in the vault, the router, or Monad does not. The containment that remains is the agent: it cannot release the position.</p>
      </section>
    </div>
  );
}
