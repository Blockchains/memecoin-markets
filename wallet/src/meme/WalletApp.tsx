// memecoin.markets wallet shell. The wallet, trade and positions logic is the monaf.ai code copied
// unchanged into ../mona (see wallet/README.md). This file only adapts App.tsx's connect/send
// plumbing to a single page with memecoin.markets branding. Non-custodial: every transaction is
// signed in the user's own wallet; no private key is created, stored or sent anywhere.
import type React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createWalletClient, custom, formatEther, formatUnits, getAddress, parseEther, parseUnits, type Address, type Hex, type WalletClient } from 'viem';
import { ChevronRight, Wallet, Zap, ArrowDownUp, RefreshCw } from 'lucide-react';
import { Btn, Card, Pill, Sheet, useToasts } from '@/mona/components/ui';
import MyMoney, { WalletGlyph } from '@/mona/components/MyMoney';
import { discoverWallets, deepLinks, INSTALL, isMobile, legacyInjected, type Discovered, type Eip1193 } from '@/mona/lib/wallets';
import { chainOf, plain, pubOf, reasonOf, resolveNet, short, type Net } from '@/mona/lib/vault';
import { chainIdNumber, ensureWalletChain, isConnectorDead, isPromptTimeout, isUserReject, pendingReceiptError, planWalletReload, preflightGas, queueWallet, receiptWaitMs, revertedReceiptError, sendViaWallet, sendWithKey, watchHeads, withDeadline } from '@/mona/lib/fastPath';
import { allowance, approveTx, buyTx, directQuoteReader, quoteBuy, quoteSellTo, sellTx, tokenBalanceSeen, type Pay, type Quoted } from '@/mona/lib/walletTrade';
import { ASSETS, USDC, type Asset } from '@/mona/lib/momentumCore';
import { everyVisible } from '@/mona/lib/rpcLimit';

export const ALPHA = "Alpha · unaudited contract · only deposit what you're happy to lose";
const CONNECT_PENDING = 'pp.connect.pending';
/** Indexed activity, showcase and sentiment files are read from monaf.ai (same data as there). */
const BASE = 'https://monaf.ai';
const ALT_RPC = 'https://rpc2.monad.xyz';

function ConnectSheet({ open, onClose, wallets, onPick, account, onDisconnect }: { open: boolean; onClose: () => void; wallets: Discovered[]; onPick: (d: Discovered) => void; account: Address | null; onDisconnect: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const links = typeof window !== 'undefined' ? deepLinks(location.href) : [];
  const mobile = isMobile();
  return (
    <Sheet open={open} onClose={onClose} title={account ? 'Wallet' : 'Your wallet'}>
      {account && <div className="mb-4 flex items-center gap-2 rounded-2xl bg-white/5 p-3"><span className="min-w-0 flex-1 truncate font-mono text-sm">{account}</span><Btn kind="ghost" onClick={onDisconnect}>Disconnect</Btn></div>}
      {wallets.length > 0 && (
        <div className="grid gap-2" data-testid="wallet-list">
          {wallets.map(w => (
            <button key={w.info.uuid} data-testid="wallet-option" onClick={async () => { setBusy(w.info.uuid); await onPick(w); setBusy(null); }} className="flex min-h-14 w-full min-w-0 items-center gap-3 rounded-2xl border border-white/10 bg-white/[0.03] px-3 text-left transition hover:border-monad/60 active:scale-[0.99]">
              {w.info.icon ? <img src={w.info.icon} alt="" className="h-9 w-9 shrink-0 rounded-xl" /> : <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-monad/20"><Wallet className="h-5 w-5 text-monad" /></span>}
              <span className="min-w-0 flex-1 truncate font-medium">{w.info.name}</span>
              {busy === w.info.uuid ? <span className="text-xs text-zinc-400">Check your wallet…</span> : <ChevronRight className="h-4 w-4 shrink-0 text-zinc-500" />}
            </button>
          ))}
        </div>
      )}
      <div className={`${wallets.length ? 'mt-4' : ''} grid grid-cols-2 gap-2`} data-testid="deeplinks">
        {links.map(l => <a key={l.id} href={l.href} rel="noopener noreferrer" onClick={() => { try { sessionStorage.setItem(CONNECT_PENDING, '1'); } catch { /* private mode */ } }} className="flex min-h-14 min-w-0 items-center gap-2 rounded-2xl border border-white/10 bg-white/[0.04] px-2.5 text-sm text-white hover:border-monad/60"><WalletGlyph id={l.id} /><span className="min-w-0 flex-1 truncate">{l.name}</span></a>)}
      </div>
      {!mobile && !wallets.length && <div className="mt-4 flex flex-wrap gap-2">{INSTALL.map(i => <a key={i.name} className="text-xs text-violet-300 underline" href={i.href} target="_blank" rel="noreferrer">Get {i.name}</a>)}</div>}
    </Sheet>
  );
}

type Send = (w: WalletClient, req: { to?: Address; data?: Hex; value?: bigint; gas?: bigint }) => Promise<{ transactionHash: Hex; status: string }>;

/** Swap MON or USDC into the monaf.ai assets and back, on the same PancakeSwap v3 router and quoter. */
function Swap({ net, account, wallet, need, send, toast, openConnect }: { net: Net; account: Address | null; wallet: WalletClient | null; need: () => Promise<boolean>; send: Send; toast: (t: React.ReactNode, k?: 'ok' | 'bad' | 'info') => void; openConnect: () => void }) {
  const quotePub = useMemo(() => directQuoteReader(net.id, net.rpc), [net]);
  const altPub = useMemo(() => directQuoteReader(net.id, ALT_RPC), [net]);
  const live = ASSETS.filter(a => a.status === 'enabled');
  const [sym, setSym] = useState(live[0]?.symbol ?? 'WETH');
  const [pay, setPay] = useState<Pay>('MON');
  const [side, setSide] = useState<'buy' | 'sell'>('buy');
  const [amt, setAmt] = useState('1');
  const [q, setQ] = useState<Quoted | null>(null);
  const [sellOut, setSellOut] = useState<bigint | null>(null);
  const [bals, setBals] = useState<Record<string, bigint | null>>({});
  const [busy, setBusy] = useState(false);
  const asset = live.find(a => a.symbol === sym) as Asset;
  const inDec = side === 'buy' ? (pay === 'USDC' ? 6 : 18) : asset.decimals;
  const amountIn = (() => { try { return parseUnits((amt || '0') as `${number}`, inDec); } catch { return 0n; } })();

  const readBals = useCallback(async () => {
    if (!account) return;
    const [mon, usdc, tok] = await Promise.all([
      quotePub.getBalance({ address: account }).catch(() => null),
      tokenBalanceSeen([quotePub, altPub], USDC, account),
      tokenBalanceSeen([quotePub, altPub], asset.address, account),
    ]);
    setBals({ MON: mon, USDC: usdc, [asset.symbol]: tok });
  }, [account, quotePub, altPub, asset]);
  useEffect(() => { void readBals(); return everyVisible(() => readBals(), 8_000); }, [readBals]);

  useEffect(() => {
    let on = true; setQ(null); setSellOut(null);
    if (amountIn <= 0n) return;
    const t = setTimeout(async () => {
      try {
        if (side === 'buy') { const r = await quoteBuy(quotePub, asset, pay, amountIn); if (on) setQ(r); }
        else { const r = await quoteSellTo(quotePub, asset, amountIn, { pay, hop: pay === 'USDC', fee: asset.fee, viaFee: 500 }); if (on) setSellOut(r); }
      } catch { if (on) { setQ(null); setSellOut(null); } }
    }, 250);
    return () => { on = false; clearTimeout(t); };
  }, [side, pay, sym, amt]); // eslint-disable-line

  const outDec = side === 'buy' ? asset.decimals : (pay === 'USDC' ? 6 : 18);
  const out = side === 'buy' ? q?.out ?? null : sellOut;
  const outSym = side === 'buy' ? asset.symbol : (pay === 'MON' ? 'WMON' : pay);
  const go = async () => {
    if (!account || !wallet) { openConnect(); return; }
    if (!(await need())) return;
    setBusy(true);
    try {
      if (side === 'buy') {
        if (!q) throw new Error('No quote yet.');
        if (pay !== 'MON') {
          const tokenIn = pay === 'USDC' ? USDC : (await import('@/mona/lib/momentumCore')).WMON;
          if ((await allowance(quotePub, tokenIn, account)) < amountIn) await send(wallet, approveTx(tokenIn, amountIn));
        }
        const rc = await send(wallet, buyTx(account, asset, pay, amountIn, q));
        toast(<>Bought {asset.symbol}. <a className="underline" href={`${net.exp}/tx/${rc.transactionHash}`} target="_blank" rel="noreferrer">View tx ↗</a></>, 'ok');
      } else {
        if (!sellOut) throw new Error('No quote yet.');
        if ((await allowance(quotePub, asset.address, account)) < amountIn) await send(wallet, approveTx(asset.address, amountIn));
        const rc = await send(wallet, sellTx(account, asset, { pay, hop: pay === 'USDC', fee: asset.fee, viaFee: 500 }, amountIn, sellOut));
        toast(<>Sold {asset.symbol}. <a className="underline" href={`${net.exp}/tx/${rc.transactionHash}`} target="_blank" rel="noreferrer">View tx ↗</a></>, 'ok');
      }
      void readBals();
    } catch (e) { toast(plain(reasonOf(e)), 'bad'); }
    finally { setBusy(false); }
  };
  const fmtB = (k: string, d: number) => { const v = bals[k]; return v == null ? '…' : Number(formatUnits(v, d)).toLocaleString('en-GB', { maximumFractionDigits: 6 }); };
  const sel = 'min-h-11 rounded-2xl border border-white/15 bg-black/30 px-3 text-sm text-white';
  return (
    <Card className="p-5" data-testid="swap">
      <div className="flex items-center justify-between"><h2 className="text-lg font-semibold text-white">Swap</h2><Pill>PancakeSwap v3 · Monad</Pill></div>
      <div className="mt-4 grid grid-cols-2 gap-2">
        <button className={`${sel} ${side === 'buy' ? 'border-monad' : ''}`} onClick={() => setSide('buy')} data-testid="swap-buy">Buy</button>
        <button className={`${sel} ${side === 'sell' ? 'border-monad' : ''}`} onClick={() => setSide('sell')} data-testid="swap-sell">Sell</button>
      </div>
      <div className="mt-3 grid grid-cols-2 gap-2">
        <label className="grid gap-1 text-xs text-zinc-400">Asset<select className={sel} value={sym} onChange={e => setSym(e.target.value as typeof sym)} data-testid="swap-asset">{live.map(a => <option key={a.symbol}>{a.symbol}</option>)}</select></label>
        <label className="grid gap-1 text-xs text-zinc-400">{side === 'buy' ? 'Pay with' : 'Receive'}<select className={sel} value={pay} onChange={e => setPay(e.target.value as Pay)} data-testid="swap-pay"><option>MON</option><option>USDC</option></select></label>
      </div>
      <label className="mt-3 grid gap-1 text-xs text-zinc-400">Amount ({side === 'buy' ? pay : asset.symbol})
        <input inputMode="decimal" value={amt} onChange={e => setAmt(e.target.value)} className="min-h-12 rounded-2xl border border-white/15 bg-black/30 px-3 font-mono text-white outline-none" data-testid="swap-amount" /></label>
      <p className="mt-3 flex items-center gap-2 text-sm text-zinc-300" data-testid="swap-quote"><ArrowDownUp className="h-4 w-4" />{out == null ? (amountIn > 0n ? 'Quoting…' : 'Enter an amount') : <>≈ <b className="font-mono">{Number(formatUnits(out, outDec)).toLocaleString('en-GB', { maximumFractionDigits: 8 })}</b> {outSym}</>}</p>
      {side === 'sell' && pay === 'MON' && <p className="mt-1 text-xs text-zinc-500">Sells to WMON (wrapped MON, 1:1).</p>}
      <Btn kind="pri" className="mt-4 w-full" disabled={busy || (account != null && out == null)} onClick={go} data-testid="swap-go">{!account ? 'Connect to swap' : busy ? 'Check your wallet…' : side === 'buy' ? `Buy ${asset.symbol}` : `Sell ${asset.symbol}`}</Btn>
      {account && <p className="mt-3 flex flex-wrap items-center gap-3 font-mono text-xs text-zinc-400" data-testid="swap-balances"><span>MON {fmtB('MON', 18)}</span><span>USDC {fmtB('USDC', 6)}</span><span>{asset.symbol} {fmtB(asset.symbol, asset.decimals)}</span><button onClick={() => readBals()} aria-label="Refresh balances"><RefreshCw className="h-3.5 w-3.5" /></button></p>}
      <p className="mt-3 text-xs text-zinc-500">You sign in your own wallet. Minimum-out protection is set from the quote; nothing is sent if the simulation reverts.</p>
    </Card>
  );
}

export default function WalletApp() {
  const [net] = useState<Net>(() => resolveNet());
  const pub = useMemo(() => pubOf(net), [net]);
  const { push: toast, view: toasts } = useToasts();
  const [tab, setTab] = useState<'money' | 'swap'>(() => (typeof location !== 'undefined' && location.hash === '#swap' ? 'swap' : 'money'));
  const [wallets, setWallets] = useState<Discovered[]>([]);
  const walletsRef = useRef<Discovered[]>([]); walletsRef.current = wallets;
  const [prov, setProv] = useState<Eip1193 | null>(null);
  const [account, setAccount] = useState<Address | null>(null);
  const [wallet, setWallet] = useState<WalletClient | null>(null);
  const [bal, setBal] = useState<bigint | null>(null);
  const [connectOpen, setConnectOpen] = useState(false);
  const [switchOn, setSwitchOn] = useState(() => { try { return sessionStorage.getItem(CONNECT_PENDING) === '1'; } catch { return false; } });
  const [needMonad, setNeedMonad] = useState(false);
  const [block, setBlock] = useState<bigint | null>(null);
  useEffect(() => discoverWallets(setWallets), []);
  useEffect(() => {
    let on = true;
    const tick = () => { if (!document.hidden) pub.getBlockNumber().then(b => on && setBlock(b)).catch(() => {}); };
    tick(); const t = setInterval(tick, 6000);
    const stop = watchHeads(net, n => on && setBlock(n));
    return () => { on = false; clearInterval(t); stop(); };
  }, [pub, net]);

  // ---------- wallet (same flow as monaf.ai App.tsx) ----------
  const sendsInFlight = useRef(0); const deferredReload = useRef(false); const watched = useRef(new WeakSet<object>());
  const session = useRef({ account: null as Address | null, wallet: null as WalletClient | null, prov: null as Eip1193 | null, net, pub, wallets });
  session.current = { account, wallet, prov, net, pub, wallets };
  const endFlight = () => { sendsInFlight.current = Math.max(0, sendsInFlight.current - 1); if (sendsInFlight.current === 0 && deferredReload.current) location.reload(); };
  const selfSwitch = useRef(false);
  const arm = (p: Eip1193) => {
    if (watched.current.has(p)) return; watched.current.add(p);
    p.on?.('accountsChanged', (accs: string[]) => {
      if (sendsInFlight.current > 0) return;
      const next = (accs?.[0] ?? '').toLowerCase();
      if (!next) { localStorage.removeItem('pp.wallet'); setAccount(null); setWallet(null); setBal(null); setProv(null); return; }
      if (next === (session.current.account ?? '').toLowerCase()) return;
      const a = getAddress(accs[0]);
      setProv(p); setAccount(a); setWallet(createWalletClient({ account: a, chain: chainOf(net), transport: custom(p, { retryCount: 0 }) }));
      pub.getBalance({ address: a }).then(setBal).catch(() => {});
    });
    p.on?.('chainChanged', (id: string) => {
      if (selfSwitch.current || sendsInFlight.current > 0) return;
      const plan = planWalletReload(sendsInFlight.current, chainIdNumber(id) !== net.id);
      if (plan === 'reload') location.reload(); else if (plan === 'defer') deferredReload.current = true;
    });
  };
  const connectWith = async (d: Discovered, silent = false) => {
    sendsInFlight.current += 1; selfSwitch.current = true;
    try {
      let accs: string[] = await withDeadline(d.provider.request({ method: silent ? 'eth_accounts' : 'eth_requestAccounts' }), 45_000, () => new Error("Your wallet didn't answer. Try connecting again."));
      if (!silent && !accs?.length) accs = await withDeadline(d.provider.request({ method: 'eth_requestAccounts' }), 45_000, () => new Error("Your wallet didn't answer. Try connecting again."));
      if (!accs?.length) { if (!silent) setSwitchOn(true); return false; }
      try { sessionStorage.removeItem(CONNECT_PENDING); } catch { /* private mode */ }
      localStorage.setItem('pp.wallet', d.info.rdns);
      await ensureWalletChain(d.provider, net);
      const a = getAddress(accs[0]);
      const client = createWalletClient({ account: a, chain: chainOf(net), transport: custom(d.provider, { retryCount: 0 }) });
      session.current = { ...session.current, account: a, prov: d.provider, wallet: client };
      setProv(d.provider); setAccount(a); setWallet(client); setConnectOpen(false); setSwitchOn(false); setNeedMonad(false);
      const b = await pub.getBalance({ address: a }); setBal(b);
      if (!silent) toast(<>Connected <b>{d.info.name}</b> · {short(a)}</>, 'ok');
      if (b === 0n && !silent) toast('Your wallet has 0 MON on Monad.', 'bad');
      arm(d.provider); deferredReload.current = false;
      return true;
    } catch (e) {
      if (!silent) { const msg = plain(reasonOf(e)); const chain = msg.startsWith('Switch your wallet'); setSwitchOn(true); setNeedMonad(chain); toast(msg, 'bad'); }
      deferredReload.current = false; return false;
    } finally { selfSwitch.current = false; endFlight(); }
  };
  const connectTap = (): Promise<boolean> => {
    const live = session.current;
    if (live.account && live.wallet) { setConnectOpen(true); return Promise.resolve(true); }
    const list = walletsRef.current;
    const rdns = (() => { try { return localStorage.getItem('pp.wallet'); } catch { return null; } })();
    const remembered = rdns ? list.find(w => w.info.rdns === rdns) : undefined;
    const injected = legacyInjected();
    const sameAsInjected = injected && list.find(w => w.provider === injected.provider);
    const pick = remembered || (list.length === 1 ? list[0] : undefined) || sameAsInjected || (list.length === 0 ? injected : null);
    if (pick) return connectWith(pick, false);
    setConnectOpen(true); return Promise.resolve(false);
  };
  const autoTried = useRef(false);
  useEffect(() => {
    if (autoTried.current) return;
    let r: string | null = null; try { r = localStorage.getItem('pp.wallet'); } catch { /* private mode */ }
    if (!r) return;
    const injected = legacyInjected();
    const d = wallets.find(w => w.info.rdns === r) || (injected && injected.info.rdns === r ? injected : null);
    if (!d) return;
    autoTried.current = true; void connectWith(d, true);
  }, [wallets]); // eslint-disable-line
  const need = async () => {
    const live = session.current;
    if (live.account && live.wallet && live.prov) {
      sendsInFlight.current += 1; selfSwitch.current = true;
      try { await ensureWalletChain(live.prov, net); return true; } finally { selfSwitch.current = false; endFlight(); }
    }
    return connectTap();
  };
  const waitReceipt = async (hash: Hex, deploy: boolean) => {
    const ms = receiptWaitMs(deploy);
    try {
      const rc = await withDeadline(pub.waitForTransactionReceipt({ hash, timeout: ms, pollingInterval: 400 }), ms + 3_000, () => pendingReceiptError(hash));
      if (rc.status !== 'success') throw revertedReceiptError(hash);
      return rc;
    } catch (e) { if ((e as { hash?: Hex }).hash) throw e; throw pendingReceiptError(hash); }
  };
  const submit = async (client: WalletClient, req: { to?: Address; data?: Hex; value?: bigint; gas?: bigint }) => {
    if (!client?.account) throw new Error('Connect your wallet first.');
    sendsInFlight.current += 1;
    try {
      const live = session.current;
      if (live.prov) await ensureWalletChain(live.prov, net);
      const gas = await preflightGas(pub, client.account.address, req);
      const hash = await queueWallet(() => sendViaWallet(client, async () => (await pub.getBlock()).baseFeePerGas ?? null, { ...req, gas }));
      return await waitReceipt(hash, !req.to);
    } finally { endFlight(); }
  };
  const send = async (w: WalletClient, req: { to?: Address; data?: Hex; value?: bigint; gas?: bigint }) => {
    try { return await submit(w, req); }
    catch (e) {
      if (isUserReject(e) || isPromptTimeout(e) || !isConnectorDead(e)) throw e;
      const rdns = localStorage.getItem('pp.wallet');
      const d = session.current.wallets.find(x => x.info.rdns === rdns);
      if (!d) throw e;
      const ok = await connectWith(d, true); const next = session.current.wallet;
      if (!ok || !next) throw e;
      return await submit(next, req);
    }
  };
  const refreshBal = () => { if (account) pub.getBalance({ address: account }).then(setBal).catch(() => {}); };
  useEffect(() => { if (!account) return; const tick = () => { if (!document.hidden) pub.getBalance({ address: account }).then(setBal).catch(() => {}); }; tick(); return everyVisible(tick, 4_000); }, [account, pub]);
  // Agent-key sends only exist for agents the user created on monaf.ai in this browser; memecoin.markets never creates a key.
  const sendAgent = async (key: Hex, req: { to: Address; data?: Hex; value?: bigint }) => waitReceipt(await sendWithKey(net, key, { ...req, gas: 0n }, pub), false);

  const canPrompt = (() => { const rdns = (() => { try { return localStorage.getItem('pp.wallet'); } catch { return null; } })(); return Boolean((rdns && wallets.some(w => w.info.rdns === rdns)) || wallets.length === 1 || legacyInjected()); })();
  const conn = account ? <><span className="h-2 w-2 shrink-0 rounded-full bg-emerald-400" /><span className="font-mono">{short(account)}</span>{bal != null && <span className="hidden font-mono tabular-nums text-zinc-400 sm:inline">{Number(formatEther(bal)).toFixed(3)}</span>}</> : (needMonad || canPrompt) ? <><Zap className="h-4 w-4" /><span>Approve</span></> : <><Wallet className="h-4 w-4" /><span>Connect</span></>;
  const tabBtn = (id: 'money' | 'swap', label: string) => <button data-testid={`tab-${id}`} onClick={() => { setTab(id); history.replaceState(null, '', id === 'swap' ? '#swap' : '#'); }} className={`inline-flex min-h-11 items-center rounded-xl px-3 text-sm ${tab === id ? 'bg-white/10 text-white' : 'text-zinc-400 hover:text-white'}`}>{label}</button>;
  void parseEther;
  return (
    <div className="min-h-dvh w-full max-w-full overflow-x-hidden pb-10" data-testid="mm-wallet">
      {toasts}
      <div className="w-full bg-amber-500/15 px-4 py-2 text-center text-xs font-medium text-amber-200" data-testid="alpha">{ALPHA}</div>
      <header className="sticky top-0 z-40 border-b border-white/5 bg-ink">
        <div className="mx-auto flex h-16 max-w-4xl items-center gap-2 px-4">
          <a href="/" className="flex min-w-0 flex-1 items-center gap-2" aria-label="memecoin.markets home"><span className="truncate text-base font-semibold text-zinc-50">memecoin.markets</span><span className="hidden text-xs text-zinc-500 sm:inline">wallet · Monad</span></a>
          <nav className="flex items-center gap-1">{tabBtn('money', 'My money')}{tabBtn('swap', 'Swap')}</nav>
          <span className="hidden text-[11px] text-zinc-500 sm:inline" data-testid="block">{block ? `#${block.toString()}` : '…'}</span>
          <button data-testid="connect" onClick={() => { void connectTap(); }} className="flex min-h-11 items-center gap-2 rounded-2xl border border-white/10 px-3 text-sm text-white">{conn}</button>
        </div>
      </header>
      <main className="mx-auto grid max-w-4xl gap-4 px-4 pt-4">
        {tab === 'swap'
          ? <Swap net={net} account={account} wallet={wallet} need={need} send={send} toast={toast} openConnect={() => { void connectTap(); }} />
          : <MyMoney net={net} pub={pub} account={account} wallet={wallet} need={need} send={send} sendAgent={sendAgent} toast={toast} refreshBal={refreshBal} base={BASE} gasPrice={null} switchOn={switchOn} needMonad={needMonad} canPrompt={canPrompt} walletCount={wallets.length} openConnect={() => { void connectTap(); }} goStart={() => { location.href = 'https://monaf.ai/start'; }} goActivity={() => { location.href = 'https://monaf.ai/activity'; }} goMomentum={() => setTab('swap')} />}
        <p className="text-center text-xs text-zinc-500">Non-custodial. Your keys stay in your wallet; memecoin.markets never sees or stores them. Wallet logic shared with <a className="underline" href="https://monaf.ai">monaf.ai</a>. {ALPHA}.</p>
      </main>
      <ConnectSheet open={connectOpen} onClose={() => setConnectOpen(false)} wallets={wallets} onPick={d => connectWith(d)} account={account} onDisconnect={() => { localStorage.removeItem('pp.wallet'); setAccount(null); setWallet(null); setBal(null); setProv(null); setConnectOpen(false); setSwitchOn(false); setNeedMonad(false); }} />
    </div>
  );
}
