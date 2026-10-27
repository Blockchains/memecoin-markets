import type React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { formatEther, type Address, type Hex, type PublicClient, type WalletClient } from 'viem';
import { ExternalLink, Plus, RefreshCw } from 'lucide-react';
import { Btn, Card, Pill, Slider, Switch } from './ui';
import { CloseAll } from './Positions';
import { Holdings, useDiscovery } from './Holdings';
import { agentGasFor, DEFAULT_GAS_PRICE, keyNeeds, pnl } from '@/mona/lib/journey';
import { addJournal, agentKey, isSynthetic, positions, subscribe, updatePos, type JourneyPos } from '@/mona/lib/journeyStore';
import { loopStatus, onLoopStatus, setLoop, tradeNow, type LoopStatus } from '@/mona/lib/agentLoop';
import { aprEffects, gasBack, readHolding, withdrawSteps, type Holding } from '@/mona/lib/money';
import { accrualPerSec, positionBoard, projectBoard, readRates, summarize, tokensPerSec, type AccrualSnap, type VaultPos, ZERO_SLOPE, type Rates } from '@/mona/lib/positionsCore';
import { formatLive, LiveMon } from './LiveMon';
import { VelocityTrades, closeAllVelocity } from './VelocityTrades';
import { loadIndex } from '@/mona/lib/activity';
import type { Row } from '@/mona/lib/activityCore';
import { everyVisible } from '@/mona/lib/rpcLimit';
import { feeCaps } from '@/mona/lib/fastPath';
import { isSimulationRevert } from '@/mona/lib/preflight';
import { sendFault, short, type Net } from '@/mona/lib/vault';
import { deepLinks } from '@/mona/lib/wallets';
import type { Receipt } from '@/mona/lib/journeyRun';

type Props = {
  net: Net; pub: PublicClient; account: Address | null; wallet: WalletClient | null;
  need: () => Promise<boolean>;
  send: (w: WalletClient, req: { to?: Address; data?: Hex; value?: bigint; gas?: bigint }) => Promise<Receipt & { status: string }>;
  sendAgent: (key: Hex, req: { to: Address; data?: Hex; value?: bigint }) => Promise<Receipt>;
  toast: (t: React.ReactNode, k?: 'ok' | 'bad' | 'info') => void;
  openConnect: () => void; goStart: () => void; goActivity: () => void; refreshBal: () => void; gasPrice: bigint | null; base: string;
  goMomentum?: () => void; switchOn?: boolean; needMonad?: boolean; canPrompt?: boolean; walletCount?: number;
};
const fmt = (x: bigint | null | undefined, d = 4) => (x == null ? 'unknown' : `${Number(formatEther(x)).toLocaleString('en-GB', { maximumFractionDigits: d })} MON`);
const REFRESH_MS = 8_000;

function usePositions(netId: number, account: Address | null): JourneyPos[] {
  const raw = useSyncExternalStore(subscribe, () => JSON.stringify(positions(netId, account)), () => '[]');
  return useMemo(() => JSON.parse(raw) as JourneyPos[], [raw]);
}
function useLoop(id: string): LoopStatus | undefined {
  const raw = useSyncExternalStore(onLoopStatus, () => JSON.stringify(loopStatus(id) ?? null), () => 'null');
  return useMemo(() => JSON.parse(raw) ?? undefined, [raw]);
}

export function WalletGlyph({ id }: { id: string }) {
  const wrap = 'grid h-8 w-8 shrink-0 place-items-center';
  if (id === 'metamask') return <span className={wrap}><svg viewBox="0 0 32 32" className="h-8 w-8" aria-hidden><rect width="32" height="32" rx="10" fill="#F6851B" /><path fill="#fff" d="M9 14.5 12.2 8l3.3 2.6L19 8l3.2 6.5-3.4 1.8 3.2 6.2-5.2-1.6L16 24l-1.8-3.1-5.2 1.6 3.2-6.2z" /></svg></span>;
  if (id === 'phantom') return <span className={wrap}><svg viewBox="0 0 32 32" className="h-8 w-8" aria-hidden><circle cx="16" cy="16" r="16" fill="#AB9FF2" /><path fill="#fff" d="M10 17.5c0-4.8 2.4-8.5 6-8.5s6 3.7 6 8.5V22H10z" /><circle cx="13.2" cy="16.5" r="1.3" fill="#AB9FF2" /><circle cx="18.8" cy="16.5" r="1.3" fill="#AB9FF2" /></svg></span>;
  if (id === 'coinbase') return <span className={wrap}><svg viewBox="0 0 32 32" className="h-8 w-8" aria-hidden><circle cx="16" cy="16" r="16" fill="#0052FF" /><rect x="10" y="10" width="12" height="12" rx="2.5" fill="#fff" /></svg></span>;
  if (id === 'okx') return <span className={wrap}><svg viewBox="0 0 32 32" className="h-8 w-8" aria-hidden><rect width="32" height="32" rx="10" fill="#111" /><path fill="#fff" d="M8 8h5v5H8zm11 0h5v5h-5zM13.5 13.5h5v5h-5zM8 19h5v5H8zm11 0h5v5h-5z" /></svg></span>;
  if (id === 'backpack') return <span className={wrap}><svg viewBox="0 0 32 32" className="h-8 w-8" aria-hidden><rect width="32" height="32" rx="10" fill="#E33E3F" /><path fill="#fff" d="M11 14h10v8.5a2 2 0 0 1-2 2h-6a2 2 0 0 1-2-2z" /><path d="M13 14v-1.2a3 3 0 0 1 6 0V14" fill="none" stroke="#fff" strokeWidth="1.7" /></svg></span>;
  if (id === 'mathwallet') return <span className={wrap}><svg viewBox="0 0 32 32" className="h-8 w-8" aria-hidden><rect width="32" height="32" rx="10" fill="#2F6BFF" /><path fill="#fff" d="M8 22V10h3.2l4.8 7.4L20.8 10H24v12h-2.8v-7.2L17.2 22h-2.4l-3.9-7.2V22z" /></svg></span>;
  if (id === 'bitget') return <span className={wrap}><svg viewBox="0 0 32 32" className="h-8 w-8" aria-hidden><rect width="32" height="32" rx="10" fill="#00F0FF" /><path fill="#04121A" d="M10 9h4.2l4.6 7.2L14.2 23H10l4.6-6.8zM18.2 9H22v14h-3.8z" /></svg></span>;
  if (id === 'imtoken') return <span className={wrap}><svg viewBox="0 0 32 32" className="h-8 w-8" aria-hidden><circle cx="16" cy="16" r="16" fill="#11C4D1" /><path fill="#fff" d="M16 7.5 22.5 12v8L16 24.5 9.5 20v-8z" /></svg></span>;
  if (id === 'tokenpocket') return <span className={wrap}><svg viewBox="0 0 32 32" className="h-8 w-8" aria-hidden><rect width="32" height="32" rx="10" fill="#2980FE" /><path fill="#fff" d="M9 12h14v9.2A2.2 2.2 0 0 1 20.8 23.4H11.2A2.2 2.2 0 0 1 9 21.2z" /><path fill="#2980FE" d="M13 12.2h6v3.2a3 3 0 0 1-6 0z" /></svg></span>;
  if (id === 'coin98') return <span className={wrap}><svg viewBox="0 0 32 32" className="h-8 w-8" aria-hidden><rect width="32" height="32" rx="10" fill="#111" /><circle cx="16" cy="16" r="7" fill="none" stroke="#F6C445" strokeWidth="2.4" /></svg></span>;
  if (id === 'onto') return <span className={wrap}><svg viewBox="0 0 32 32" className="h-8 w-8" aria-hidden><rect width="32" height="32" rx="10" fill="#1B9FFF" /><circle cx="16" cy="16" r="6.5" fill="none" stroke="#fff" strokeWidth="2.4" /></svg></span>;
  if (id === 'keplr') return <span className={wrap}><svg viewBox="0 0 32 32" className="h-8 w-8" aria-hidden><rect width="32" height="32" rx="10" fill="#1F1638" /><path fill="#8B7CFF" d="M10 8h4.2l3.8 6.2L21.8 8H26l-6.2 8L26 24h-4.2l-3.8-6.2L14.2 24H10l6.2-8z" /></svg></span>;
  if (id === 'binance') return <span className={wrap}><svg viewBox="0 0 32 32" className="h-8 w-8" aria-hidden><rect width="32" height="32" rx="10" fill="#F3BA2F" /><path fill="#111" d="m16 8 3.2 3.2L16 14.4 12.8 11.2zm-6.2 6.2L13 17.4 9.8 20.6 6.6 17.4zm6.2 2.2 3.2 3.2L16 23l-3.2-3.2zm6.2-2.2 3.2 3.2-3.2 3.2-3.2-3.2z" /></svg></span>;
  return <span className={wrap}><svg viewBox="0 0 32 32" className="h-8 w-8" aria-hidden><circle cx="16" cy="16" r="16" fill="#0500FF" /><path fill="#fff" d="M16 7.5 23 11v6.2c0 4.2-2.8 6.8-7 8.3-4.2-1.5-7-4.1-7-8.3V11z" /></svg></span>;
}

export default function MyMoney(p: Props) {
  const { net, pub, account } = p;
  const list = usePositions(net.id, account);
  const [hold, setHold] = useState<Map<string, Holding>>(new Map());
  const [rates, setRates] = useState<Rates | null>(null);
  const [loading, setLoading] = useState(false);
  const [readAt, setReadAt] = useState(0);
  const [closeAll, setCloseAll] = useState(false);
  const [idxRows, setIdxRows] = useState<Row[]>([]);
  const listKey = list.map(x => `${x.id}:${x.journal.length}`).join();
  const listRef = useRef(list); listRef.current = list;
  const disc = useDiscovery(net, pub, account);

  const seq = useRef(0);
  const load = useCallback(async (manual = false) => {
    if (!account) return;
    const my = ++seq.current; // only the newest read may land, so a slow older read never shows stale values
    if (manual) setLoading(true);
    try {
      const r = await readRates(pub, null); if (my !== seq.current) return; setRates(r);
      const hs = await Promise.all(listRef.current.map(x => readHolding(pub, account, x, r)));
      if (my !== seq.current) return;
      for (const h of hs) if (h.derivedShares != null && h.pos.shares == null) updatePos(net.id, account, h.pos.id, x => ({ ...x, shares: h.derivedShares!.toString() }));
      setHold(new Map(hs.map(h => [h.pos.id, h]))); setReadAt(Date.now());
    } finally { if (my === seq.current) setLoading(false); }
  }, [pub, account, net.id]);
  const loadRef = useRef(load); loadRef.current = load;
  useEffect(() => { void loadRef.current(); return everyVisible(() => loadRef.current(), REFRESH_MS); }, [account, listKey]);
  // Indexed activity (no RPC): rows for my vaults and my aPriori deposits.
  useEffect(() => {
    if (!account || net.id !== 143) return;
    let on = true;
    const go = () => loadIndex(p.base).then(idx => {
      if (!on || !idx) return;
      const mine = new Set(listRef.current.filter(x => x.strategy !== 'earn-low').map(x => x.address.toLowerCase()));
      const me = account.toLowerCase();
      setIdxRows(idx.latest.filter(r => (r.v && mine.has(r.v)) || (r.a === me && r.k.startsWith('md-'))));
    }).catch(() => {});
    go(); return everyVisible(go, 120_000);
  }, [account, net.id, listKey, p.base]);

  const bookRef = useRef({ wei: 0n, per: 0n, at: 0, sig: '' });

  if (!account) {
    const later = p.needMonad ? 'monad' : p.canPrompt || (p.walletCount ?? 0) > 0 ? 'approve' : 'open';
    const links = typeof window !== 'undefined' ? deepLinks(location.href) : [];
    return (
      <div className="mx-auto flex w-full max-w-xl" data-testid="money-empty">
        <section className="flex min-h-[calc(100dvh-10.5rem)] w-full flex-col rounded-[28px] border border-white/15 bg-[radial-gradient(90%_55%_at_100%_0%,rgba(196,181,253,0.45),transparent_46%),linear-gradient(180deg,#221c3d_0%,#101018_55%)] p-4 shadow-[0_0_80px_-28px_#a78bfa]" data-testid="connect-again">
          {later === 'open' ? (
            <>
              <h1 className="text-3xl font-semibold leading-[1.1] tracking-tight text-white">Open it in your wallet.</h1>
              <div className="mt-4 grid flex-1 grid-cols-2 content-start gap-2">
                {links.map(l => (
                  <a key={l.id} href={l.href} rel="noopener noreferrer" onClick={() => { try { sessionStorage.setItem('pp.connect.pending', '1'); } catch { /* private mode */ } }} className="flex min-h-14 items-center gap-2 rounded-2xl bg-white px-2.5 text-left text-[13px] font-semibold text-zinc-950 active:scale-[0.98]"><WalletGlyph id={l.id} /><span className="min-w-0 flex-1 leading-tight">{l.name}</span></a>
                ))}
              </div>
            </>
          ) : (
            <>
              <h1 className="text-4xl font-semibold leading-[1.05] tracking-tight text-white">{later === 'monad' ? 'Approve Monad.' : 'Approve the connection.'}</h1>
              <div className="relative grid flex-1 place-items-center" aria-hidden>
                <span className={`absolute h-48 w-48 rounded-full blur-3xl ${later === 'monad' ? 'bg-violet-400/25' : 'bg-emerald-400/20'}`} />
                <span className={`absolute h-28 w-28 rounded-full border animate-[future-ring_2.4s_ease-out_infinite] ${later === 'monad' ? 'border-violet-200/70' : 'border-emerald-200/70'}`} />
                <span className={`absolute h-44 w-44 rounded-full border animate-[future-ring_2.4s_ease-out_infinite] [animation-delay:700ms] ${later === 'monad' ? 'border-violet-300/40' : 'border-white/25'}`} />
                <span className={`relative grid h-24 w-24 place-items-center rounded-[28px] shadow-[0_0_48px_-8px_#34d399] ${later === 'monad' ? 'bg-violet-400 text-zinc-950 shadow-violet-400/50' : 'bg-white text-zinc-950'}`}>
                  {later === 'monad'
                    ? <svg viewBox="0 0 32 32" className="h-12 w-12" fill="currentColor"><path d="M16 3 28 10v12L16 29 4 22V10zm0 6.2L9.2 13 16 17l6.8-4zM8 15.2v5.2l6 3.6v-5.2zm10 8.8 6-3.6v-5.2l-6 3.6z" /></svg>
                    : <svg viewBox="0 0 32 32" className="h-12 w-12" fill="none" stroke="currentColor" strokeWidth="2.2"><circle cx="11" cy="16" r="5" /><circle cx="21" cy="16" r="5" /><path d="M14.5 16h3" /></svg>}
                </span>
              </div>
              <button type="button" onClick={() => p.openConnect()} className="min-h-16 w-full rounded-2xl bg-emerald-400 text-xl font-semibold text-zinc-950 shadow-[0_18px_40px_-12px_#34d399] transition active:scale-[0.98]">Approve</button>
            </>
          )}
        </section>
      </div>
    );
  }

  const sum = disc.d && disc.rates ? summarize(disc.d, account, disc.rates) : null;
  const board = disc.d && disc.rates ? positionBoard(disc.d, account, disc.slope, disc.rates) : null;
  const hide = new Set(list.map(x => x.address.toLowerCase()));
  const discovering = !disc.d;
  return (
    <div className="mx-auto grid w-full max-w-xl gap-4" data-testid="money" data-discovery={discovering ? 'running' : 'done'}>
      <Card>
        <div className="flex items-center gap-2"><h1 className="mr-auto text-xl font-semibold text-zinc-50">My money</h1>
          <Btn kind="ghost" className="px-3" onClick={() => { void load(true); void disc.reload(); }} disabled={loading || disc.busy} data-testid="money-refresh" aria-label="Refresh"><RefreshCw className={`h-4 w-4 ${loading || disc.busy ? 'animate-spin' : ''}`} /></Btn></div>
        {!board ? <div className="mt-2 font-mono text-3xl text-white" data-testid="money-total-wrap"><span className="inline-block h-8 w-40 animate-pulse rounded-lg bg-white/10" data-testid="money-total-skeleton" /></div> : <SyncedMoney board={board} slope={disc.slope} bookRef={bookRef} />}
        <VelocityTrades net={net} pub={pub} account={account} wallet={p.wallet} need={p.need} send={p.send} toast={(t, k) => p.toast(t, k)} staking={(board?.rows ?? []).map(r => ({ id: r.id, title: r.title, sub: r.sub, wei: r.wei, perSec: r.perSec }))} usdcPerMon={disc.rates?.usdcPerMon ?? null} bookRef={bookRef} />
        <p className="mt-1 text-xs text-zinc-500" data-testid="money-total-note">{!sum ? 'Finding everything this wallet owns on-chain…' : `Live from the chain. Staking digits move at the measured reward rate. Open velocity trades are included at the live sell quote.${sum.walletMon != null && sum.walletMon > 0n ? ` Spare MON (${fmt(sum.walletMon)}) is not in this total.` : ' Spare MON is not in this total.'}${sum.unknown ? ` ${sum.unknown} unpriced item(s) that are not these trades are left out.` : ''}`}</p>
        <div className="mt-3 grid grid-cols-2 gap-2">
          <Btn kind="pri" className="min-h-12" onClick={p.goStart} data-testid="money-add"><Plus className="h-4 w-4" />Add money</Btn>
          <Btn kind="danger" className="min-h-12" disabled={!p.wallet} onClick={async () => {
            if (!(await p.need())) return;
            const err = await closeAllVelocity({ pub, account, wallet: p.wallet, need: p.need, send: p.send });
            if (err) { p.toast(err, 'bad'); return; }
            setCloseAll(true);
          }} data-testid="close-all">Withdraw all funds</Btn>
        </div>
      </Card>

      {discovering && !list.length && <Card className="grid gap-3" data-testid="money-loading">{[0, 1, 2].map(i => <div key={i} className="flex items-center gap-3"><span className="h-4 flex-1 animate-pulse rounded bg-white/10" /><span className="h-4 w-20 animate-pulse rounded bg-white/10" /></div>)}</Card>}

      {sum?.nothing && !list.length && <Card className="grid gap-2 text-center" data-testid="money-none">
        <p className="text-sm text-zinc-300">Nothing here yet.</p>
        <p className="text-xs text-zinc-500">This wallet owns no vault, pool, aprMON or staked tokens on Monad mainnet. Start one in a few taps.</p>
        <Btn kind="pri" className="min-h-12" onClick={p.goStart}>Start</Btn>
      </Card>}

      {list.slice().sort((a, b) => {
        const va = hold.get(a.id)?.value ?? disc.d?.vaults.find(v => v.vault.toLowerCase() === a.address.toLowerCase())?.navMon ?? 0n;
        const vb = hold.get(b.id)?.value ?? disc.d?.vaults.find(v => v.vault.toLowerCase() === b.address.toLowerCase())?.navMon ?? 0n;
        return va === vb ? a.id.localeCompare(b.id) : va > vb ? -1 : 1;
      }).map(x => {
        const chain = disc.d?.vaults.find(v => v.vault.toLowerCase() === x.address.toLowerCase());
        return <PositionCard key={x.id} pos={x} h={hold.get(x.id)} chain={chain} slope={disc.slope} {...p} account={account} reload={load} idxRows={idxRows.filter(r => r.t * 1000 >= x.createdAt - 120_000 && (x.strategy === 'earn-low' ? r.k.startsWith('md-') && r.a === account.toLowerCase() : r.v === x.address.toLowerCase()))} />;
      })}

      {disc.d && disc.rates && <Holdings p={{ net, pub, account, wallet: p.wallet, need: p.need, send: p.send, sendAgent: p.sendAgent, refreshBal: p.refreshBal }} d={disc.d} rates={disc.rates} hide={hide} reload={() => { void disc.reload(); void load(); }} aprNote={list.some(x => x.strategy === 'earn-low') ? 'includes your Earn · Low position above' : undefined} />}

      {(list.length > 0 || (sum && !sum.nothing)) && <button className="min-h-11 text-sm text-violet-300 underline" onClick={p.goActivity}>All activity →</button>}
      {closeAll && p.wallet && <CloseAll net={net} pub={pub} account={account} wallet={p.wallet} need={p.need} send={p.send as any} toast={p.toast}
        onClose={() => setCloseAll(false)} onDone={async () => { await returnAgentGas(p, list); void load(); void disc.reload(); p.refreshBal(); }} />}
    </div>
  );
}

/** After Withdraw everything: stop the agents and send each agent key's leftover gas back to the wallet. */
async function returnAgentGas(p: Omit<Props, 'account'> & { account: Address | null }, list: JourneyPos[]) {
  const acct = p.account!;
  for (const x of list) {
    if (x.loop) setLoop(p.net.id, acct, x.id, false);
    const key = agentKey(x.agent); if (!key || !x.agent) continue;
    const bal = await p.pub.getBalance({ address: x.agent }).catch(() => 0n);
    const v = gasBack(bal, feeCaps().maxFeePerGas);
    if (v <= 0n) continue;
    try { const rc = await p.sendAgent(key, { to: acct, value: v }); addJournal(p.net.id, acct, x.id, { h: rc.transactionHash, dir: 'act', label: `Agent returned ${fmt(v)} of unused gas` }); }
    catch { /* dust or a busy key: shown on the card, user can retry */ }
  }
}

function SyncedMoney({ board, slope, bookRef }: { board: { rows: { id: string; title: string; sub: string; wei: bigint; perSec: bigint; qty: bigint }[]; total: bigint; perSec: bigint }; slope: typeof ZERO_SLOPE; bookRef: { current: { wei: bigint; per: bigint; at: number; sig: string } } }) {
  const boardRef = useRef(board);
  boardRef.current = board;
  const snaps = useRef(new Map<string, AccrualSnap>());
  const [view, setView] = useState(() => projectBoard(board, snaps.current, typeof performance !== 'undefined' ? performance.now() : 0));
  useEffect(() => {
    let raf = 0;
    let last = '';
    const frame = (now: number) => {
      const next = projectBoard(boardRef.current, snaps.current, now);
      const b = bookRef.current;
      const dt = BigInt(Math.max(0, Math.floor(now - b.at)));
      const vel = b.wei + (b.per * dt) / 1000n;
      const hero = next.hero + vel;
      const per = next.per + b.per;
      const sig = `${per}|${formatLive(hero)}|${next.rows.map(r => `${r.perSec}:${formatLive(r.shown)}`).join(',')}`;
      if (sig !== last) { last = sig; setView({ ...next, hero, per }); }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [bookRef]);
  return (
    <>
      <div className="mt-2 font-mono text-3xl text-white" data-testid="money-total-wrap">
        <LiveMon plain wei={view.hero} perSec={view.per} testid="money-total" className="text-3xl" />
      </div>
      <StakingRate slope={slope} perSec={view.per} />
    </>
  );
}

function StakingRate({ slope, perSec }: { slope: typeof ZERO_SLOPE; perSec: bigint }) {
  const bits = ([['sMON', slope.aprPct.sMON], ['aprMON', slope.aprPct.aprMON], ['gMON', slope.aprPct.gMON]] as const).filter(([, n]) => n > 0);
  const hour = Number(perSec * 3600n) / 1e18;
  if (!bits.length) return <p className="mt-1 text-xs text-zinc-500" data-testid="money-apr">Staking rate: no exchange-rate increase in the longest window the chain still serves, so the tail stays flat until the next reward sync. Spare MON does not accrue.</p>;
  return <p className="mt-1 text-xs text-emerald-200/90" data-testid="money-apr">Realized staking rate ({slope.window}): {bits.map(([k, n]) => `${k} ${n.toFixed(1)}%/yr`).join(' · ')}. Staked receipts add about +{hour.toLocaleString('en-GB', { maximumFractionDigits: 6 })} MON/hour between chain reads. Spare MON does not.</p>;
}

function PositionCard(p: Props & { pos: JourneyPos; h?: Holding; chain?: VaultPos; slope: typeof ZERO_SLOPE; account: Address; reload: (manual?: boolean) => Promise<void>; idxRows: Row[] }) {
  const { pos, h, net } = p;
  const s = h?.s;
  const tokens = p.chain?.tokens ?? h?.tokens ?? [];
  const native = p.chain?.native ?? h?.native ?? 0n;
  const value = p.chain ? p.chain.navMon : h?.value ?? null;
  const livePnl = h ? pnl({ value, deposited: h.deposited, withdrawn: h.withdrawn }) : null;
  const loop = useLoop(pos.id);
  const [pct, setPct] = useState(100);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const isPool = s?.kind === 'clip' || s?.kind === 'spread';
  const price = p.gasPrice ?? DEFAULT_GAS_PRICE;
  const plan = h ? withdrawSteps(h, p.account, pct) : null;
  const claimable = h?.requests.filter(r => r.claimable) ?? [];
  const queued = h?.requests.filter(r => !r.claimable) ?? [];

  const withdraw = async () => {
    if (!h || !plan || !p.wallet) return;
    setBusy('withdraw'); setMsg(null);
    try {
      if (plan.steps.some(x => x.who === 'wallet') && !(await p.need())) return;
      const before = h.value;
      const hashes: Hex[] = [];
      // Agent-key steps need gas on the key; if it ran low, the wallet tops it up first (one signature, returned at 100%).
      const agentSteps = plan.steps.filter(x => x.who === 'agent').length; const key0 = agentKey(pos.agent);
      if (agentSteps && key0 && pos.agent) {
        let need = 0n; for (let i = 0; i < agentSteps; i++) need += keyNeeds(200_000n, price);
        const kb = await p.pub.getBalance({ address: pos.agent }).catch(() => need);
        if (kb < need) {
          if (!(await p.need())) return;
          const rc = await p.send(p.wallet, { to: pos.agent, value: need - kb + 1_000_000_000_000_000n });
          addJournal(net.id, p.account, pos.id, { h: rc.transactionHash, dir: 'act', label: 'Topped up agent gas for the withdrawal' });
          for (let i = 0; i < 15 && (await p.pub.getBalance({ address: pos.agent }).catch(() => 0n)) < need; i++) await new Promise(r => setTimeout(r, 1000));
        }
      }
      for (const st of plan.steps) {
        let rc: Receipt;
        const key = agentKey(pos.agent);
        if (st.who === 'agent' && key) {
          try { rc = await p.sendAgent(key, st.req); }
          catch (e) { if (!(isSimulationRevert(e) && st.fallback)) throw e; if (!(await p.need())) return; rc = await p.send(p.wallet, st.fallback); }
        } else if (st.who === 'agent') {
          if (!st.fallback) throw new Error('The agent key for this vault is not in this browser. Use Withdraw everything: it moves everything back with your wallet as the owner.');
          if (!(await p.need())) return; rc = await p.send(p.wallet, st.fallback);
        } else rc = await p.send(p.wallet, st.req);
        hashes.push(rc.transactionHash);
        if (s?.kind === 'aprmon') {
          // On-chain effects of the request / claim, so this position only ever counts its own aprMON.
          const fx = aprEffects(rc.logs ?? [], p.account);
          updatePos(net.id, p.account, pos.id, x => ({ ...x, shares: (() => { const cur = BigInt(x.shares ?? h.shares.toString()) - fx.reqShares; return (cur > 0n ? cur : 0n).toString(); })(), reqIds: [...(x.reqIds ?? []).filter(id => !fx.claimedIds.includes(id)), ...fx.reqIds] }));
          if (fx.claimedAssets > 0n) addJournal(net.id, p.account, pos.id, { h: rc.transactionHash, dir: 'out', amt: fx.claimedAssets.toString(), label: 'Claimed from aPriori' });
        }
      }
      // Withdrawn amount = the drop in the position's on-chain value (a queued request does not change it until claimed).
      const r = await readRates(p.pub, null); const after = await readHolding(p.pub, p.account, pos, r);
      const out = before != null && after.value != null && before > after.value ? before - after.value : 0n;
      if (s?.kind !== 'aprmon') hashes.forEach((hh, i) => addJournal(net.id, p.account, pos.id, { h: hh, dir: i === hashes.length - 1 && out > 0n ? 'out' : 'act', amt: i === hashes.length - 1 && out > 0n ? out.toString() : undefined, label: plan.steps[i]?.label }));
      else hashes.forEach((hh, i) => addJournal(net.id, p.account, pos.id, { h: hh, dir: 'act', label: plan.steps[i]?.label }));
      // 100%: the position is closed, so the agent stops and sends its unused gas back to you.
      if (pct >= 100 && s?.kind !== 'aprmon') await returnAgentGas(p, [pos]);
      p.refreshBal(); await p.reload();
      setMsg({ ok: true, text: s?.kind === 'aprmon' && !claimable.length ? 'Requested. aPriori releases it in about 12–18 hours; come back and press Claim.' : `Done. ${plan.note}` });
    } catch (e) { setMsg({ ok: false, text: sendFault(e).text }); } finally { setBusy(null); }
  };
  const topUp = async () => {
    if (!pos.agent || !p.wallet || !s) return;
    setBusy('gas'); setMsg(null);
    try {
      if (!(await p.need())) return;
      const want = agentGasFor(s, price);
      const rc = await p.send(p.wallet, { to: pos.agent, value: want });
      addJournal(net.id, p.account, pos.id, { h: rc.transactionHash, dir: 'act', label: `Topped up agent gas with ${fmt(want)}` });
      setMsg({ ok: true, text: `Sent ${fmt(want)} of gas to the agent key.` }); p.refreshBal(); await p.reload();
    } catch (e) { setMsg({ ok: false, text: sendFault(e).text }); } finally { setBusy(null); }
  };

  const recent = [...pos.journal].sort((a, b) => b.at - a.at).slice(0, 6);
  const idxNew = p.idxRows.filter(r => !pos.journal.some(j => j.h.toLowerCase() === r.h)).slice(0, 4);
  return (
    <Card className="grid gap-3" data-testid="money-pos" data-strategy={pos.strategy} data-address={pos.address}>
      <div className="flex min-w-0 items-start gap-2">
        <div className="min-w-0 flex-1"><div className="truncate font-semibold text-zinc-50">{s?.name ?? pos.strategy}</div>
          <a className="font-mono text-xs text-violet-300" href={`${net.exp}/address/${pos.address}`} target="_blank" rel="noreferrer">{short(pos.address)} ↗</a></div>
        <div className="text-right"><div className="font-mono text-lg text-white" data-testid="pos-value">{!h && !p.chain ? <span className="inline-block h-6 w-24 animate-pulse rounded bg-white/10" /> : value == null ? <span data-testid="pos-live">unknown</span> : <LiveMon wei={value} perSec={tokensPerSec(tokens, p.slope) + (s?.kind === 'aprmon' && h ? accrualPerSec(h.shares, p.slope.aprMON) : 0n)} testid="pos-live" className="text-lg" />}</div>
          {livePnl && <div className={`font-mono text-xs tabular-nums ${livePnl.abs >= 0n ? 'text-emerald-300' : 'text-red-300'}`} data-testid="pos-pnl">{livePnl.abs >= 0n ? '+' : '−'}{fmt(livePnl.abs < 0n ? -livePnl.abs : livePnl.abs, 5)} ({livePnl.pct.toFixed(2)}%)</div>}
        </div>
      </div>
      {h && <p className="text-[11px] text-zinc-500" data-testid="pnl-note">{livePnl ? `P&L since deposit: today's on-chain value + what you withdrew − what you deposited (${fmt(h.deposited)}), from your transactions recorded on this device. Gas not included.` : 'P&L: not tracked on this device.'}</p>}
      {(h || p.chain) && (tokens.length > 0 || native > 0n) && <div className="text-xs text-zinc-300">{native > 0n && <span>{fmt(native)} · </span>}{tokens.map(t => <span key={t.address}>{(Number(t.amount) / 10 ** t.decimals).toLocaleString('en-GB', { maximumFractionDigits: 4 })} {t.sym}{t.monValue != null ? ` ≈ ${fmt(t.monValue)}` : ''} </span>)}</div>}
      {h?.notes.map((n, i) => <p key={i} className="text-[11px] text-zinc-500">{n}</p>)}

      {isPool && <div className="rounded-2xl bg-black/30 p-2" data-testid="agent-status" data-state={loop?.state ?? (pos.loop ? 'starting' : 'paused')}>
        <Switch on={!!pos.loop} onChange={v => setLoop(net.id, p.account, pos.id, v)} testid="loop-toggle" label={pos.loop ? 'Agent on' : 'Agent off'} sub={pos.loop ? (loop?.note ?? 'Starting… it checks prices every few seconds while this page is open.') : 'Not trading. Your MON stays in the pool.'} />
        <div className="px-3 pb-1 text-[11px] text-zinc-500">Agent gas left: {fmt(h?.agentGas)} · {loop?.trades ?? 0} trade(s) this session · {loop?.checks ?? 0} checks{loop?.lastTx && <> · <a className="underline" href={`${net.exp}/tx/${loop.lastTx}`} target="_blank" rel="noreferrer">last trade ↗</a></>}. Profit is not guaranteed.</div>
        {pos.loop && <Btn kind="ghost" className="w-full" disabled={loop?.state === 'sending'} onClick={() => tradeNow(pos.id)} data-testid="trade-now">Run one round trip now (costs ≈ {fmt(((s?.kind === 'clip' ? 420_000n : 520_000n) * price), 3)} of agent gas; sends only if the pool gets back more than it sells)</Btn>}
        {(loop?.state === 'no-gas' || (h?.agentGas != null && h.agentGas < 50_000_000_000_000_000n)) && <Btn kind="soft" className="w-full" disabled={!!busy} onClick={topUp} data-testid="topup">{busy === 'gas' ? 'Sending…' : `Top up agent gas (${fmt(s ? agentGasFor(s, price) : 0n, 3)})`}</Btn>}
      </div>}

      {h && (h.value ?? 0n) > 0n || claimable.length ? <div className="grid gap-2 rounded-2xl border border-white/10 p-3" data-testid="withdraw-box">
        <div className="flex items-center justify-between text-sm"><span className="text-zinc-300">Withdraw</span><span className="font-mono text-zinc-50" data-testid="pct">{pct}%</span></div>
        <Slider label="Withdraw percentage" testid="pct-slider" min={25} max={100} step={25} value={pct} onChange={setPct} />
        <div className="grid grid-cols-3 gap-2">{[25, 50, 100].map(x => <Btn key={x} kind={pct === x ? 'soft' : 'ghost'} className="min-h-11" onClick={() => setPct(x)} data-testid={`pct-${x}`}>{x}%</Btn>)}</div>
        {plan && <p className="text-[11px] text-zinc-400" data-testid="withdraw-note">{plan.note}{plan.steps.length ? ` ${plan.steps.filter(x => x.who === 'wallet').length} wallet signature(s)${plan.steps.some(x => x.who === 'agent') ? ', agent-key steps sign in this browser' : ''}.` : ''}</p>}
        <Btn kind="pri" className="min-h-12" disabled={!!busy || !plan?.steps.length} onClick={withdraw} data-testid="withdraw">{busy === 'withdraw' ? 'Working…' : claimable.length && s?.kind === 'aprmon' ? `Claim${pct ? ` + request ${pct}%` : ''}` : `Withdraw ${pct}%`}</Btn>
      </div> : h ? <p className="text-xs text-zinc-500">Empty.</p> : null}
      {queued.length > 0 && <p className="text-xs text-amber-200" data-testid="queued">{queued.length} withdrawal(s) queued at aPriori ({fmt(queued.reduce((a, r) => a + r.assets, 0n))}). Claim appears here when ready (about 12–18 hours).</p>}
      {msg && <p className={`break-words rounded-2xl border p-3 text-xs ${msg.ok ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-100' : 'border-red-500/40 bg-red-500/10 text-red-100'}`} data-testid={msg.ok ? 'withdraw-ok' : 'withdraw-error'}>{msg.text}</p>}

      {(recent.length > 0 || idxNew.length > 0) && <div data-testid="pos-activity">
        <div className="mb-1 text-[11px] uppercase tracking-wider text-zinc-500">Activity</div>
        {recent.map(j => <a key={j.h} href={isSynthetic(j) ? `${net.exp}/address/${pos.address}` : `${net.exp}/tx/${j.h}`} target="_blank" rel="noreferrer" className="flex min-h-9 items-center gap-2 text-xs text-zinc-300 hover:text-white"><span className="min-w-0 flex-1 truncate">{j.dir === 'in' ? `📥 Deposit ${fmt(j.amt ? BigInt(j.amt) : null)}` : j.dir === 'out' ? `↩️ Withdrew ${fmt(j.amt ? BigInt(j.amt) : null)}` : `🤖 ${j.label ?? 'Agent action'}`}</span><span className="shrink-0 text-zinc-500">{ago(j.at)}</span><ExternalLink className="h-3 w-3 shrink-0 opacity-50" /></a>)}
        {idxNew.map(r => <a key={r.h} href={`${net.exp}/tx/${r.h}`} target="_blank" rel="noreferrer" className="flex min-h-9 items-center gap-2 text-xs text-zinc-400 hover:text-white"><span className="min-w-0 flex-1 truncate">{r.l ?? IDX_LABEL[r.k] ?? r.k}</span><Pill>indexed</Pill></a>)}
      </div>}
    </Card>
  );
}
const IDX_LABEL: Record<string, string> = { 'md-deposit': '🌱 aPriori deposit', 'md-request': '⏳ aPriori withdrawal requested', 'md-redeem': '↩️ aPriori withdrawal claimed', create: '🛡️ Vault created', deposit: '📥 Deposit', withdraw: '↩️ Withdrawal', pay: '💸 Agent payment', call: '🤖 Agent action', 'token-out': '↩️ Token withdrawn', sweep: '🧹 Sweep' };
const ago = (t: number) => { const s = Math.max(0, Math.round((Date.now() - t) / 1000)); return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.floor(s / 60)}m ago` : s < 86400 ? `${Math.floor(s / 3600)}h ago` : `${Math.floor(s / 86400)}d ago`; };
