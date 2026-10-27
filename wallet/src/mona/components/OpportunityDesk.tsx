import { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { encodeFunctionData, getAddress, parseUnits, type Address, type Hex, type PublicClient, type WalletClient } from 'viem';
import { assetBy, monPerAsset, USDC, V4_FACTORY, WMON, vaultCallAbi } from '@/mona/lib/momentumCore';
import { tokenBalance } from '@/mona/lib/momentumData';
import { noteUsd, usdOffers } from '@/mona/lib/usdBook';
import { bindOppEnter } from '@/mona/lib/oppPlan';
import { bindGasCharge, billWhenMined, deskAddress, deskCovers, payTradingProfit, sendDesk, unlockDesk } from '@/mona/lib/deskSession';
import { boundDesk } from '@/mona/lib/deskBind';
import { GAS_FLOAT, gasOwed, settleGasOwed, tradingProfit, V3_FACTORY, cachedVault, factoryCap, forgetVault, lockedCreate, lockedEntry, lockedSell, lockedUnwrap, releaseVaultWmon, rememberVault, vaultForExecutor, vaultIsOpen, vaultMatches, ownedVaults, readVaultHoldings, type VaultHolding } from '@/mona/lib/deskVault';
import { selectFocus, tradable, feeOk, USDC_MON_EST, roundTripAt, type CostPay } from '@/mona/lib/velocityFocus';
import { runExitTick, exitWhy } from '@/mona/lib/exitPlan';
import { sendFault, type Net } from '@/mona/lib/vault';
import { watchHeads } from '@/mona/lib/fastPath';
import {
  GAS_RESERVE, allowance, approveTx, buyTx, claimClose, directQuoteReader, directSpotReader, formatPay, fundPlan, fundTx, markFill, markFills, minOutOf, monForUsdc, monWeiAtSpot, payLabel, quoteBuy, quoteSellTo, qtyAtSpot, readFills, readSpots, recordedQty, releaseClose, samePrice, sellFill, spotNow, subscribeFills, syncWalletAssets, tokenBalanceOf, tokenBalanceSeen, tradeQty, usdcForMon, writeFills,
  type Pay, type Fund, type WalletFill,
} from '@/mona/lib/walletTrade';
import { useVelocityBook } from './VelocityBook';
import type { Offer } from '@/mona/lib/velocityBook';

type Receipt = { transactionHash: Hex };
type Props = {
  net: Net;
  pub: PublicClient;
  account: Address | null;
  wallet: WalletClient | null;
  need: () => Promise<boolean>;
  send: (w: WalletClient, req: { to?: Address; data?: Hex; value?: bigint; gas?: bigint; quick?: boolean }) => Promise<Receipt>;
  toast: (t: string, k?: 'ok' | 'bad' | 'info') => void;
  openConnect: () => void;
  goSetup?: () => void;
};

const RANGE: Record<Pay, { min: number; max: number; marks: number[] }> = {
  MON: { min: 1, max: 500, marks: [1, 5, 10, 25, 50, 100, 500] },
  WMON: { min: 1, max: 500, marks: [1, 5, 10, 25, 50, 100, 500] },
  USDC: { min: 1, max: 500, marks: [1, 5, 10, 25, 50, 100, 500] },
};
const LIVE_ASSETS = ['WETH', 'WBTC', 'cbBTC', 'USDCm'] as const;
function fmtHeld(amount: bigint, decimals: number): string {
  const n = Number(amount) / 10 ** decimals;
  if (!Number.isFinite(n)) return '–';
  const digits = n >= 100 ? 2 : n >= 1 ? 4 : 6;
  return n.toLocaleString('en-GB', { maximumFractionDigits: digits });
}
const decOf = (pay: Pay) => (pay === 'USDC' ? 6 : 18);

function keyMon(v: bigint): string {
  const n = Number(v) / 1e18;
  if (!Number.isFinite(n)) return '–';
  return n.toLocaleString('en-GB', { minimumFractionDigits: 4, maximumFractionDigits: 6 });
}
function fmtPool(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '–';
  if (n >= 100) return n.toLocaleString('en-GB', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  if (n >= 1) return n.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
  return n.toLocaleString('en-GB', { maximumSignificantDigits: 5 });
}
function fmtBps(bps: number): string {
  if (!Number.isFinite(bps)) return '0.00';
  const abs = Math.abs(bps);
  return abs >= 10 ? bps.toFixed(1) : bps.toFixed(2);
}
function sanitizeAmount(v: string): string {
  const cleaned = v.replace(/[^\d.]/g, '').replace(/^\./, '0.');
  const i = cleaned.indexOf('.');
  if (i < 0) return cleaned.slice(0, 10);
  return `${cleaned.slice(0, i).slice(0, 10)}.${cleaned.slice(i + 1).replace(/\./g, '').slice(0, 8)}`;
}
function activeAmount(custom: string, preset: number): string {
  const s = custom.trim();
  if (!s || !/^\d+(\.\d*)?$/.test(s)) return String(preset);
  const body = s.endsWith('.') ? s.slice(0, -1) : s;
  if (!body || /^0+(\.0+)?$/.test(body)) return String(preset);
  return body;
}
function toUnits(label: string, decimals: number): bigint | null {
  const [w, f = ''] = label.split('.');
  const cut = f.slice(0, decimals);
  const s = cut ? `${w}.${cut}` : w;
  try {
    const v = parseUnits(s, decimals);
    return v > 0n ? v : null;
  } catch { return null; }
}
function logPos(n: number, min: number, max: number): number {
  const a = Math.log(min);
  const b = Math.log(max);
  return (Math.log(Math.min(max, Math.max(min, n))) - a) / (b - a || 1);
}
function fromLog(t: number, min: number, max: number): number {
  const v = Math.exp(Math.log(min) + Math.min(1, Math.max(0, t)) * (Math.log(max) - Math.log(min)));
  const step = v >= 50 ? 1 : v >= 10 ? 0.5 : 0.1;
  return Math.round(v / step) * step;
}
function trimWhy(s: string) {
  return s.replace(/\s+/g, ' ').trim();
}
function within<T>(p: Promise<T>, ms: number): Promise<T | null> {
  return new Promise(resolve => {
    const t = setTimeout(() => resolve(null), ms);
    p.then(v => { clearTimeout(t); resolve(v); }, () => { clearTimeout(t); resolve(null); });
  });
}
function fmtMove(n: number | null | undefined) {
  if (n == null || !Number.isFinite(n)) return '–';
  return `${n >= 0 ? '+' : ''}${n.toFixed(2)}%`;
}
function holdLabel(h: number): string {
  if (h < 1) return `${Math.round(h * 60)}m`;
  return `${h}h`;
}
function heatStyle(n: number | null) {
  const v = n == null || !Number.isFinite(n) ? 0 : Math.max(-3, Math.min(3, n));
  const up = v >= 0;
  const mag = Math.min(1, Math.abs(v) / 1.5);
  const H = up ? 152 : 350;
  const L = 18 + mag * 22;
  const glow = up ? 'rgba(52,211,153,0.55)' : 'rgba(251,113,133,0.45)';
  return {
    background: `linear-gradient(180deg, hsl(${H} 70% ${L + 12}%), hsl(${H} 70% ${Math.max(24, L - 4)}%))`,
    boxShadow: `inset 0 1px 0 rgba(255,255,255,0.45), 0 0 22px -6px ${glow}`,
  };
}

type HeatTape = {
  at?: number;
  legs?: Partial<Record<'ETH' | 'BTC' | 'SOL', { s15?: number | null; m1?: number | null; m5?: number | null; flow?: number | null }>>;
  market?: { sym: string; m5: number | null; h1: number | null; liq: number | null; vol: number | null; exec: string | null }[];
} | null;

function MarketHeat({ tape, age }: { tape: HeatTape; age: number | null }) {
  const [sweep, setSweep] = useState(0);
  const [bars, setBars] = useState<number[]>([]);
  const [flash, setFlash] = useState<string[]>([]);
  const spark = useRef<number[]>([]);
  const prev = useRef(new Map<string, number | null>());
  useEffect(() => {
    const t = setInterval(() => { if (document.visibilityState === 'visible') setSweep(Date.now() % 2000); }, 200);
    return () => clearInterval(t);
  }, []);
  const cells = tape?.market ?? [];
  useEffect(() => {
    const s = tape?.legs?.ETH?.s15;
    if (s != null && Number.isFinite(s)) {
      const next = [...spark.current, s].slice(-28);
      spark.current = next;
      setBars(next);
    }
    const hit: string[] = [];
    for (const c of tape?.market ?? []) {
      const was = prev.current.get(c.sym);
      if (was !== undefined && was !== c.m5) hit.push(c.sym);
      prev.current.set(c.sym, c.m5);
    }
    if (!hit.length) return;
    setFlash(hit);
    const id = setTimeout(() => setFlash([]), 700);
    return () => clearTimeout(id);
  }, [tape?.at]);
  const liquid = cells.filter(c => (c.liq ?? 0) >= 5_000 || (c.vol ?? 0) >= 1_000);
  const n = liquid.length;
  const green = n ? liquid.filter(c => (c.h1 ?? 0) > 0).length / n : null;
  const hot = liquid.filter(c => (c.m5 ?? 0) > 1.5).length;
  const coldN = liquid.filter(c => (c.m5 ?? 0) < -1.5).length;
  const m5s = liquid.map(c => c.m5).filter((x): x is number => x != null && Number.isFinite(x)).sort((a, b) => a - b);
  const med = m5s.length ? m5s[Math.floor(m5s.length / 2)] : null;
  const buckets = [
    { k: '< −1', n: liquid.filter(c => (c.m5 ?? 0) < -1).length, up: false },
    { k: '−1–0', n: liquid.filter(c => (c.m5 ?? 0) >= -1 && (c.m5 ?? 0) < 0).length, up: false },
    { k: '0–1', n: liquid.filter(c => (c.m5 ?? 0) >= 0 && (c.m5 ?? 0) < 1).length, up: true },
    { k: '> 1', n: liquid.filter(c => (c.m5 ?? 0) >= 1).length, up: true },
  ];
  const peak = Math.max(1, ...buckets.map(b => b.n));
  const cold = green != null && green <= 0.35;
  const broad = green != null && green >= 0.6;
  const guide = n < 8
    ? 'The board is still filling. A card still needs this pool and the USD tape.'
    : cold
      ? `Board is cold${med != null ? `, median 5m ${fmtMove(med)}` : ''}${coldN ? `, ${coldN} pools under −1.5%` : ''}.`
      : broad
        ? `${Math.round((green ?? 0) * 100)}% green on 1h${hot ? `, ${hot} ripping on 5m` : ''}.`
        : `Mixed board, ${Math.round((green ?? 0) * 100)}% green on 1h. Sign only when this pool and the USD tape agree.`;
  const majors = (['ETH', 'BTC', 'SOL'] as const).map(k => tape?.legs?.[k]);
  const maxBar = Math.max(0.05, ...bars.map(x => Math.abs(x)));
  const heatKeys = ['cbBTC', 'WBTC', 'WETH', 'USDCm'] as const;
  const heatPick = new Map<string, { sym: string; m5: number | null }>();
  for (const c of cells) {
    const key = c.sym === 'USDCm' || c.sym === 'USDC' ? 'USDCm' : c.exec === 'WETH' || c.exec === 'WBTC' || c.exec === 'cbBTC' ? c.exec : '';
    if (!key || heatPick.has(key)) continue;
    heatPick.set(key, { sym: key, m5: c.m5 });
  }
  const shown = heatKeys.map(k => heatPick.get(k) ?? { sym: k, m5: null });
  return (
    <div className="grid min-w-0 gap-2 overflow-hidden rounded-3xl border border-white/10 bg-black/30 p-3" data-testid="market-heat">
      <div className="flex min-w-0 items-baseline gap-2">
        <h3 className="min-w-0 flex-1 text-sm font-semibold text-zinc-50">Market heat</h3>
        <span className="shrink-0 font-mono text-[11px] text-zinc-400" data-testid="market-heat-breadth">{age == null ? 'Waiting' : `${age}s`}</span>
      </div>
      <div className="h-1 overflow-hidden rounded-full bg-white/15" aria-hidden>
        <div className="h-full rounded-full bg-violet-200" style={{ width: `${(sweep / 2000) * 100}%` }} />
      </div>
      <div className="grid grid-cols-3 gap-1">
        {(['ETH', 'BTC', 'SOL'] as const).map((k, i) => {
          const leg = majors[i];
          return (
            <div key={k} className="min-w-0 overflow-hidden rounded-xl px-2 py-1.5" style={heatStyle(leg?.s15 ?? leg?.m5 ?? null)}>
              <div className="truncate text-[11px] font-semibold text-white">{k}</div>
              <div className="font-mono text-sm tabular-nums text-white">{fmtMove(leg?.s15 ?? null)} <span className="text-[10px] text-white/80">15s</span></div>
              <div className="truncate font-mono text-[10px] text-white/90">1m {fmtMove(leg?.m1)} · 5m {fmtMove(leg?.m5)}</div>
            </div>
          );
        })}
      </div>
      <div className="flex h-7 min-w-0 items-end gap-px overflow-hidden" aria-hidden>
        {bars.map((v, i) => (
          <span key={i} className={`min-w-0 flex-1 rounded-sm ${v >= 0 ? 'bg-emerald-300' : 'bg-rose-300'}`} style={{ height: `${Math.max(18, (Math.abs(v) / maxBar) * 100)}%` }} />
        ))}
      </div>
      <div className="grid grid-cols-4 gap-1">
        {buckets.map(b => (
          <div key={b.k} className="min-w-0">
            <div className="flex h-8 items-end overflow-hidden rounded bg-white/10">
              <div className={`w-full ${b.up ? 'bg-emerald-300' : 'bg-rose-300'}`} style={{ height: `${Math.max(b.n ? 18 : 0, (b.n / peak) * 100)}%` }} />
            </div>
            <div className="mt-0.5 truncate text-center font-mono text-[9px] text-zinc-400">{b.k} {b.n}</div>
          </div>
        ))}
      </div>
      <div className="grid grid-cols-4 gap-1">
        {shown.map(c => (
          <div key={c.sym} className={`min-w-0 overflow-hidden rounded-xl px-1.5 py-1 ${flash.includes(c.sym) ? 'ring-2 ring-white' : ''}`} style={heatStyle(c.m5)}>
            <div className="truncate text-[10px] font-semibold text-white">{c.sym === 'USDCm' ? 'USDC' : c.sym}</div>
            <div className="font-mono text-[11px] font-semibold tabular-nums text-white">{fmtMove(c.m5)}</div>
          </div>
        ))}
      </div>
      <p className="text-[11px] leading-4 text-zinc-400">{guide}</p>
    </div>
  );
}

function SignalMeter({ score, ink }: { score: number; ink?: boolean }) {
  const n = Number.isFinite(score) ? Math.max(-1, Math.min(1, score)) : 0;
  const mag = Math.abs(n);
  const up = n >= 0;
  return (
    <div className="mt-2 flex items-center gap-2">
      <div className="flex h-2.5 min-w-0 flex-1 gap-1">
        {[0, 1, 2, 3].map(i => {
          const fill = Math.max(0, Math.min(1, mag * 4 - i));
          return (
            <span key={i} className={`relative h-full min-w-8 flex-1 overflow-hidden rounded-full ${ink ? 'bg-zinc-200' : 'bg-white/10'}`}>
              <span className={`absolute inset-y-0 left-0 rounded-full ${up ? 'bg-emerald-400' : 'bg-rose-400'}`} style={{ width: `${fill * 100}%` }} />
            </span>
          );
        })}
      </div>
      <span className={`w-12 shrink-0 text-right font-mono text-xs tabular-nums ${up ? (ink ? 'text-emerald-700' : 'text-emerald-300') : (ink ? 'text-rose-700' : 'text-rose-300')}`}>{up ? '+' : ''}{n.toFixed(2)}</span>
    </div>
  );
}

function LiveAge({ at }: { at: number | null }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => { if (document.visibilityState === 'visible') setNow(Date.now()); }, 200);
    return () => clearInterval(t);
  }, []);
  if (at == null) return <span>…</span>;
  const s = Math.max(0, now - at) / 1000;
  return <span className={s < 1.2 ? 'text-emerald-300' : 'text-zinc-400'}>{s < 10 ? `${s.toFixed(1)}s` : `${Math.round(s)}s`}</span>;
}

export function OpportunityDesk(p: Props) {
  const { book, tape: fast, tapeAt } = useVelocityBook();
  const [pay, setPay] = useState<Pay>('MON');
  const [size, setSize] = useState(50);
  const [custom, setCustom] = useState('');
  const [drag, setDrag] = useState<number | null>(null);
  const [plan, setPlan] = useState({ hold: 0.25, stop: 1.1, target: 1.6 });
  const [more, setMore] = useState(false);
  const [bals, setBals] = useState<{ mon: bigint; usdc: bigint; wmon: bigint } | null>(null);
  const [walletBals, setWalletBals] = useState<{ mon: bigint; usdc: bigint; wmon: bigint } | null>(null);
  const [heldCoins, setHeldCoins] = useState<{ WBTC: bigint; WETH: bigint; USDCm: bigint } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [desk, setDesk] = useState<Address | null>(null);
  const [vault, setVault] = useState<Address | null>(null);
  const [gasBal, setGasBal] = useState<bigint | null>(null);
  const [deskOwner, setDeskOwner] = useState<Address | null>(null);
  const [fills, setFills] = useState<WalletFill[]>([]);
  const [walletFills, setWalletFills] = useState<WalletFill[]>([]);
  const [owned, setOwned] = useState<{ address: Address; name: string }[]>([]);
  const [holds, setHolds] = useState<VaultHolding[] | null>(null);
  const [showReturn, setShowReturn] = useState(false);
  const [stick, setStick] = useState<string[]>([]);
  const [lead, setLead] = useState<string | null>(null);
  const [hits, setHits] = useState(0);
  const [prints, setPrints] = useState(0);
  const [closedN, setClosedN] = useState(0);
  const [auto, setAuto] = useState(true);
  const [marks, setMarks] = useState<Record<string, number>>({});
  const [px, setPx] = useState<Record<string, { mon: number; bps: number }>>({});
  const [head, setHead] = useState<bigint | null>(null);
  const [execSym, setExecSym] = useState<string | null>(null);
  const [execFund, setExecFund] = useState<Fund | null>(null);
  const [execPhase, setExecPhase] = useState('');
  const entering = useRef<string | null>(null);
  const arming = useRef(false);
  const closing = useRef(false);
  const selling = useRef(new Set<string>());
  const tried = useRef(new Map<string, number>());
  const payRef = useRef(pay);
  const sizeRef = useRef(size);
  const customRef = useRef(custom);
  const vaultRef = useRef(vault);
  const deskRef = useRef(desk);
  const planRef = useRef(plan);
  payRef.current = pay;
  sizeRef.current = size;
  customRef.current = custom;
  vaultRef.current = vault;
  deskRef.current = desk;
  planRef.current = plan;
  const note = (id: string, text: string) => setNotes(n => ({ ...n, [id]: text }));
  const amt = activeAmount(custom, size);
  const notional = (pay === 'USDC' ? Number(amt) * USDC_MON_EST : Number(amt)) || 0;
  const costPay: CostPay = pay === 'USDC' ? 'USDC' : 'MON';
  const stream = selectFocus((book ?? []).filter(o => feeOk(o.symbol, notional, costPay)), stick, notional, costPay);
  const streamKey = stream.map(o => o.symbol).join('|');
  const callKey = stream.map(o => `${o.symbol}:${o.name}`).join('|');
  const passing = (book ?? []).filter(o => o.pass && (o.symbol === 'WETH' || o.symbol === 'WBTC' || o.symbol === 'cbBTC'));
  const calls = stream.filter(o => o.focus);
  const held = new Map<string, Offer>();
  for (const o of calls) held.set(o.symbol, o);
  for (const s of LIVE_ASSETS) {
    if (held.has(s) || !feeOk(s, notional, costPay)) continue;
    const ranked = (book ?? []).filter(o => o.symbol === s).sort((a, b) => Number(b.pass) - Number(a.pass) || Number(b.focus) - Number(a.focus) || Number(b.aligned) - Number(a.aligned) || a.holdH - b.holdH || b.score - a.score);
    if (ranked[0]) held.set(s, ranked[0]);
  }
  const openers = (['WETH', 'WBTC', 'cbBTC'] as const).map(s => held.get(s)).filter((o): o is Offer => !!o);
  const usd = usdOffers(fast?.legs?.ETH?.m5 ?? null);
  const bestOf = (symbol: string) => (book ?? []).filter(o => o.symbol === symbol).sort((a, b) => Number(b.focus) - Number(a.focus) || Number(b.pass) - Number(a.pass) || b.score - a.score)[0];
  const direct = {
    USDCm: { id: 'usdcm-direct', name: 'USDC pool', why: 'Buy USDC on the WMON pool. MON, wETH and wBTC can pay this execution.' },
    WETH: { id: 'weth-direct', name: 'wETH pool', why: 'Buy wETH on the WMON pool. MON, USDC and wBTC can pay this execution.' },
    WBTC: { id: 'wbtc-direct', name: 'wBTC pool', why: 'Buy wBTC on the WMON pool. MON, USDC and wETH can pay this execution.' },
    cbBTC: { id: 'cbbtc-direct', name: 'cbBTC pool', why: 'Buy cbBTC on the WMON pool. MON, USDC, wETH and wBTC can pay this execution.' },
  };
  const cards = (['USDCm', 'WETH', 'WBTC', 'cbBTC'] as const).map(symbol => {
    if (symbol === 'USDCm') return usd[0] ?? { ...direct.USDCm, symbol, focus: false, score: 0 };
    return held.get(symbol) ?? bestOf(symbol) ?? { ...direct[symbol], symbol, focus: false, score: 0 };
  });
  const funded = !!vault;

  useEffect(() => {
    const symbols = streamKey ? streamKey.split('|').filter(Boolean) : [];
    setStick(prev => prev.length === symbols.length && prev.every((s, i) => s === symbols[i]) ? prev : symbols);
  }, [streamKey]);
  const printKey = (['ETH', 'BTC', 'SOL'] as const).map(k => fast?.legs?.[k]?.px ?? '').join('|');
  const lastPrint = useRef('');
  const seenCalls = useRef(new Set<string>());
  useEffect(() => {
    if (tapeAt == null) return;
    const moved = printKey && printKey !== '||' && printKey !== lastPrint.current;
    if (printKey && printKey !== '||') lastPrint.current = printKey;
    if (moved || tapeAt) setPrints(n => n + 1);
  }, [tapeAt, printKey]);
  useEffect(() => {
    const ids = [...callKey.split('|').filter(Boolean), ...openers.map(o => `${o.symbol}:${o.name}`)];
    let added = 0;
    for (const id of ids) {
      if (seenCalls.current.has(id)) continue;
      seenCalls.current.add(id);
      added += 1;
    }
    if (added) setHits(n => n + added);
  }, [callKey, openers.map(o => o.id).join('|')]);

  useEffect(() => {
    if (p.net.id !== 143) return;
    let on = true;
    let seen = -1n;
    let inflight = false;
    let want: bigint | null = null;
    const prev = new Map<string, number>();
    const reader = directSpotReader(p.net.id, p.net.rpc);
    const paint = (spots: Awaited<ReturnType<typeof readSpots>>, block: bigint) => {
      const next: Record<string, { mon: number; bps: number }> = {};
      for (const s of LIVE_ASSETS) {
        const a = assetBy(s);
        const spot = spots[s];
        if (!a || !spot) continue;
        const mon = monPerAsset(spot.sqrt, spot.mon, a.decimals);
        if (!Number.isFinite(mon) || mon <= 0) continue;
        const was = prev.get(s);
        const bps = was && was > 0 ? ((mon - was) / was) * 10_000 : 0;
        prev.set(s, mon);
        next[s] = { mon, bps };
        if (s === 'USDCm') noteUsd(mon);
        if (s === 'USDCm') {
          const usd = 1 / mon;
          const wasMon = prev.get('MON');
          const monBps = wasMon && wasMon > 0 ? ((usd - wasMon) / wasMon) * 10_000 : 0;
          prev.set('MON', usd);
          next.MON = { mon: usd, bps: monBps };
        }
      }
      if (Object.keys(next).length) setPx(next);
      setHead(block);
    };
    const kick = (block: bigint) => {
      want = block;
      if (inflight) return;
      inflight = true;
      void (async () => {
        try {
          while (on && want != null) {
            const block = want;
            want = null;
            try {
              const spots = await readSpots(reader, [...LIVE_ASSETS]);
              if (!on) return;
              if (want != null) continue;
              paint(spots, block);
            } catch { /* the last print stays */ }
          }
        } finally {
          inflight = false;
          if (on && want != null) kick(want);
        }
      })();
    };
    const note = (n: bigint) => {
      if (!on || n <= seen) return;
      seen = n;
      setHead(n);
      kick(n);
    };
    const stop = watchHeads(p.net, note);
    void reader.getBlockNumber().then(note).catch(() => {});
    const poll = setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      void reader.getBlockNumber().then(note).catch(() => {});
    }, 400);
    return () => { on = false; stop(); clearInterval(poll); };
  }, [p.net]);

  useEffect(() => {
    if (!fills.length || p.net.id !== 143) return;
    let on = true;
    const reader = directSpotReader(p.net.id, p.net.rpc);
    const tick = async () => {
      const q = await markFills(reader, '0x0000000000000000000000000000000000000000', fills).catch(() => ({} as Record<string, bigint>));
      if (!on) return;
      const next: Record<string, number> = {};
      for (const f of fills) {
        const back = q[f.id];
        const spent = BigInt(f.spent);
        if (back == null || spent <= 0n) continue;
        next[f.id] = Number((back - spent) * 10000n / spent) / 100;
      }
      setMarks(m => ({ ...m, ...next }));
    };
    void tick();
    const t = setInterval(() => { if (document.visibilityState === 'visible') void tick(); }, 1_000);
    return () => { on = false; clearInterval(t); };
  }, [fills, p.net.id, p.net.rpc]);

  useEffect(() => {
    let on = true;
    void unlockDesk().then(a => { if (on && a) setDesk(a); });
    try { if (localStorage.getItem('pp.velocity.auto') === '0') setAuto(false); } catch { /* */ }
    return () => { on = false; };
  }, []);

  useEffect(() => {
    if (!desk) return;
    const cached = cachedVault();
    if (!cached) return;
    let on = true;
    void (async () => {
      const open = await vaultIsOpen(p.pub, cached).catch(() => false);
      if (!on) return;
      const ok = await vaultMatches(p.pub, cached, desk, p.account);
      if (!on || !ok) { if (!ok && !open) forgetVault(); return; }
      if (!ok) return;
      rememberVault(cached, desk);
      setVault(cached);
    })();
    return () => { on = false; };
  }, [p.pub, desk, p.account]);

  useEffect(() => {
    if (!p.account) { setWalletFills([]); return; }
    const pull = () => setWalletFills(readFills(p.account!));
    pull();
    return subscribeFills(p.account, pull);
  }, [p.account]);
  useEffect(() => {
    if (!vault) { setFills([]); return; }
    const pull = () => setFills(readFills(vault));
    pull();
    return subscribeFills(vault, pull);
  }, [vault]);

  useEffect(() => {
    if (!p.account || p.net.id !== 143) { setOwned([]); return; }
    let on = true;
    void Promise.all([ownedVaults(p.pub, V3_FACTORY, p.account), ownedVaults(p.pub, V4_FACTORY, p.account)]).then(([a, b]) => {
      if (!on) return;
      const seen = new Set<string>();
      setOwned([...a.map(address => ({ address, name: 'Locked' })), ...b.map(address => ({ address, name: 'Open' }))].filter(v => {
        const k = v.address.toLowerCase();
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      }));
    }).catch(() => {});
    return () => { on = false; };
  }, [p.account, p.net.id, p.pub, vault]);

  useEffect(() => {
    if (!owned.length || p.net.id !== 143) { setHolds([]); return; }
    let on = true;
    const fast = directSpotReader(p.net.id, p.net.rpc);
    let pulling = false;
    const pull = async () => {
      if (pulling) return;
      pulling = true;
      try {
        const rows = await readVaultHoldings(fast, owned.map(o => o.address)).catch(() => null);
        if (!on || !rows) return;
        await readSpots(fast, ['WETH', 'WBTC', 'cbBTC']).catch(() => undefined);
        if (on) setHolds(rows);
      } finally { pulling = false; }
    };
    void pull();
    const t = setInterval(() => { if (document.visibilityState === 'visible') void pull(); }, 4_000);
    return () => { on = false; clearInterval(t); };
  }, [owned, p.net.id, p.net.rpc]);

  useEffect(() => {
    if (!desk || !p.account || p.net.id !== 143 || vault) return;
    let on = true;
    void vaultForExecutor(p.pub, V3_FACTORY, p.account, desk).then(async v => {
      if (!on || !v) return;
      const mine = await vaultMatches(p.pub, v, desk, p.account).catch(() => false);
      if (!on || !mine) return;
      rememberVault(v, desk);
      setVault(v);
    }).catch(() => {});
    return () => { on = false; };
  }, [desk, p.account, p.net.id, p.pub, vault]);

  useEffect(() => {
    if (p.net.id !== 143 || !p.account) { setWalletBals(null); return; }
    let on = true;
    const acct = p.account;
    const tick = async () => {
      const fast = directSpotReader(p.net.id, p.net.rpc);
      const btc = assetBy('WBTC');
      const eth = assetBy('WETH');
      const usd = assetBy('USDCm');
      const [wMon, wUsdc, wWmon, wbtc, weth, wusd] = await Promise.all([
        Promise.any([fast.getBalance({ address: acct }), p.pub.getBalance({ address: acct })]).catch(() => null),
        Promise.any([
          tokenBalance(fast, USDC, acct),
          tokenBalance(p.pub, USDC, acct),
        ]).catch(() => null),
        Promise.any([
          tokenBalance(fast, WMON, acct),
          tokenBalance(p.pub, WMON, acct),
        ]).catch(() => null),
        btc ? Promise.any([tokenBalance(fast, btc.address, acct), tokenBalance(p.pub, btc.address, acct)]).catch(() => null) : Promise.resolve(0n),
        eth ? Promise.any([tokenBalance(fast, eth.address, acct), tokenBalance(p.pub, eth.address, acct)]).catch(() => null) : Promise.resolve(0n),
        usd ? Promise.any([tokenBalance(fast, usd.address, acct), tokenBalance(p.pub, usd.address, acct)]).catch(() => null) : Promise.resolve(0n),
      ]);
      if (!on) return;
      if (wMon != null && wUsdc != null && wWmon != null) setWalletBals({ mon: wMon, usdc: wUsdc, wmon: wWmon });
      if (wbtc != null && weth != null && wusd != null) {
        setHeldCoins({ WBTC: wbtc, WETH: weth, USDCm: wusd });
        syncWalletAssets(acct, { WBTC: wbtc, WETH: weth, USDCm: wusd });
      }
      const who = vault ?? desk;
      const [mon, usdc, wmon, owner] = await Promise.all([
        vault ? fast.getBalance({ address: vault }).catch(() => 0n) : Promise.resolve(0n),
        who ? tokenBalance(fast, USDC, who).catch(() => 0n) : Promise.resolve(0n),
        who ? tokenBalance(fast, WMON, who).catch(() => 0n) : Promise.resolve(0n),
        vault ? fast.readContract({ address: vault, abi: vaultCallAbi, functionName: 'owner' }).catch(() => null) as Promise<Address | null> : Promise.resolve(null),
      ]);
      if (!on) return;
      setBals({ mon, usdc, wmon });
      if (owner) setDeskOwner(getAddress(owner));
    };
    void tick();
    const t = setInterval(() => { if (document.visibilityState === 'visible') void tick(); }, 1_000);
    return () => { on = false; clearInterval(t); };
  }, [vault, desk, p.account, p.net.id, p.pub]);

  useEffect(() => {
    if (!desk || p.net.id !== 143) { setGasBal(null); return; }
    let on = true;
    const fast = directSpotReader(p.net.id, p.net.rpc);
    const key = desk;
    const read = async () => {
      const gas = await Promise.race([
        Promise.any([
          fast.getBalance({ address: key }),
          p.pub.getBalance({ address: key }),
        ]).catch(() => null),
        new Promise<bigint | null>(resolve => setTimeout(() => resolve(null), 1_200)),
      ]);
      if (on && gas != null) setGasBal(prev => (prev === gas ? prev : gas));
    };
    void read();
    const t = setInterval(() => { if (document.visibilityState === 'visible') void read(); }, 1_000);
    return () => { on = false; clearInterval(t); };
  }, [desk, p.net.id, p.net.rpc, p.pub]);

  useEffect(() => {
    bindGasCharge(async () => {
      const box = (vaultRef.current ?? cachedVault()) as Address | null;
      const keyAddr = deskRef.current;
      const owed = gasOwed();
      if (!box || !keyAddr || !p.wallet || !p.account || owed <= 0n) return;
      const [have, keyBal] = await Promise.all([
        directSpotReader(p.net.id, p.net.rpc).getBalance({ address: box }).catch(() => 0n),
        directSpotReader(p.net.id, p.net.rpc).getBalance({ address: keyAddr }).catch(() => 0n),
      ]);
      const short = keyBal < GAS_FLOAT ? GAS_FLOAT - keyBal : 0n;
      const pay = owed + short;
      if (pay <= 0n || have <= pay || !(await p.need())) return;
      await p.send(p.wallet, { to: box, data: encodeFunctionData({ abi: vaultCallAbi, functionName: 'withdraw', args: [keyAddr, pay] }) });
      settleGasOwed(owed);
      setGasBal(b => (b == null ? pay : b + pay));
    });
    return () => bindGasCharge(null);
  }, [p]);

  useEffect(() => {
    if (!vault || p.net.id !== 143) return;
    let on = true;
    let busy = false;
    const sweep = async () => {
      if (!on || busy || document.visibilityState !== 'visible') return;
      busy = true;
      try {
        const fast = directSpotReader(p.net.id, p.net.rpc);
        const wrapped = await tokenBalance(fast, WMON, vault).catch(() => 0n);
        if (wrapped < 1_000_000_000_000_000n) return;
        await sendDesk(p.net, fast, { ...lockedUnwrap(vault, wrapped), gas: 160_000n }, { receiptMs: 0, gasMs: 200 });
      } catch { /* still wrapped; the next pass tries again */ }
      finally { busy = false; }
    };
    void sweep();
    const t = setInterval(() => void sweep(), 1_500);
    return () => { on = false; clearInterval(t); };
  }, [vault, p]);

  const range = RANGE[pay];
  const liveAmt = Number(amt);
  const slideN = Number.isFinite(liveAmt) && liveAmt > 0 ? liveAmt : size;
  const slideT = Math.round(logPos(slideN, range.min, range.max) * 1000);
  const pick = (n: number) => { setDrag(null); customRef.current = ''; setCustom(''); setSize(n); };
  const slideTo = (t: number) => { setDrag(t); customRef.current = ''; setCustom(''); setSize(fromLog(t / 1000, range.min, range.max)); };
  const spendOf = (coin: Pay) => {
    if (coin === 'USDC') return walletBals?.usdc ?? null;
    if (coin === 'WMON') return walletBals?.wmon ?? null;
    if (walletBals == null && bals == null) return null;
    const wallet = walletBals?.mon ?? 0n;
    const vault = (bals?.mon ?? 0n) + (bals?.wmon ?? 0n);
    return wallet > vault ? wallet : vault;
  };
  const unit = payLabel(pay);

  useEffect(() => {
    if (busy !== 'arm') return;
    const t = setTimeout(() => setBusy(b => (b === 'arm' ? null : b)), 4_000);
    return () => clearTimeout(t);
  }, [busy]);

  const arm = useCallback(async () => {
    if (!p.account || !p.wallet) { p.openConnect(); return; }
    if (p.net.id !== 143) { note('arm', 'This runs on Monad mainnet. Nothing was sent.'); return; }
    if (arming.current) return;
    arming.current = true;
    setBusy('arm');
    try {
      const key = deskRef.current ?? await unlockDesk();
      if (!key) return;
      setDesk(key);
      const fast = directSpotReader(p.net.id, p.net.rpc);
      const existing = await Promise.race([
        vaultForExecutor(fast, V3_FACTORY, p.account, key).then(v => ({ done: true as const, v })),
        new Promise<{ done: false }>(resolve => { setTimeout(() => resolve({ done: false }), 1_500); }),
      ]);
      // A slow lookup must not sit on Arming. The trade can still go from the wallet.
      if (!existing.done) return;
      if (existing.v) {
        const open = await within(vaultIsOpen(fast, existing.v), 800);
        if (open !== true) {
          if (open === false) { rememberVault(existing.v, key); setVault(existing.v); }
          return;
        }
      }
      const bal = await within(fast.getBalance({ address: p.account }), 800);
      if (bal != null && bal < GAS_RESERVE) { note('arm', 'Need a little MON in the wallet to pay gas. Nothing was sent.'); return; }
      const approved = await Promise.race([
        p.need(),
        new Promise<boolean>(resolve => { setTimeout(() => resolve(false), 12_000); }),
      ]);
      if (!approved || !p.wallet) return;
      const cap = await within(factoryCap(fast), 800);
      const made = lockedCreate(key, cap ?? 1000n * 10n ** 18n);
      await p.send(p.wallet, { to: made.to, data: made.data });
      const v = await within(vaultForExecutor(fast, V3_FACTORY, p.account, key), 2_000);
      if (!v) return;
      rememberVault(v, key);
      setVault(v);
      p.toast('Vault armed.', 'ok');
    } catch (e) {
      const fault = sendFault(e);
      if (!/desk will not send|not in this browser|not in the vault|no vault is bound|network is busy|already open|couldn.t finish reading/i.test(fault.text)) note('arm', fault.text);
    } finally {
      arming.current = false;
      setBusy(b => (b === 'arm' ? null : b));
    }
  }, [p]);

  const enter = useCallback(async (o: { id: string; symbol: string; name: string }, fund: Fund = 'MON') => {
    const fail = (text: string) => { note(o.id, text); return { ok: false as const, text }; };
    if (entering.current) return fail('A trade is already sending.');
    if (p.net.id !== 143) return fail('This runs on Monad mainnet. Nothing was sent.');
    const a = assetBy(o.symbol);
    if (!a) return fail('That asset is not on the book. Nothing was sent.');
    const payNow = payRef.current;
    const label = activeAmount(customRef.current, sizeRef.current);
    let amountIn = toUnits(label, decOf(payNow));
    if (amountIn == null) return fail('Enter a size greater than 0. Nothing was sent.');
    if (fund === 'MON') {
      const fit = fundPlan(o.symbol, 'MON', {
        walletMon: walletBals?.mon ?? 0n,
        vaultMon: (bals?.mon ?? 0n) + (bals?.wmon ?? 0n),
        weth: heldCoins?.WETH ?? 0n,
        wbtc: heldCoins?.WBTC ?? 0n,
        usdc: heldCoins?.USDCm ?? 0n,
        sizeMon: amountIn,
      });
      if (!fit.ok) return fail('Not enough MON to enter. Nothing was sent.');
      amountIn = fit.amountIn;
    }
    let box: Address | null = payNow === 'MON' && o.symbol !== 'USDCm' ? vaultRef.current : null;
    const key = deskRef.current ?? deskAddress();
    const bound = boundDesk();
    const trusted = !!(box && key && bound && bound.vault === box.toLowerCase() && bound.executor === key.toLowerCase());
    if (box && key && p.account && !trusted) {
      const matched = await within(vaultMatches(directSpotReader(p.net.id, p.net.rpc), box, key, p.account), 250);
      if (matched === false) { forgetVault(); setVault(null); box = null; }
    } else if (!box || !key) box = null;
    entering.current = o.id;
    setBusy(o.id);
    setExecSym(o.symbol);
    setExecFund(fund);
    setExecPhase('Sending');
    try {
      const fast = directQuoteReader(p.net.id, p.net.rpc);
      if (fund !== 'MON') {
        if (fund === 'USDC') {
          if (o.symbol === 'USDCm') return fail('That position is already USDC. Nothing was sent.');
          if (!p.account || !p.wallet) { p.openConnect(); return fail('Connect a wallet. Nothing was sent.'); }
          const usdc = assetBy('USDCm');
          if (!usdc) return fail('USDC is not on the book. Nothing was sent.');
          const acct = p.account;
          const bal = await within(tokenBalance(fast, usdc.address, acct), 700);
          if (bal == null || bal <= 0n) return fail('No USDC in the wallet. Nothing was sent.');
          let spots = { usd: spotNow('USDCm'), card: spotNow(o.symbol) };
          if (!spots.usd || !spots.card) {
            const fresh = await within(readSpots(fast, ['USDCm', o.symbol]), 700);
            spots = { usd: fresh?.USDCm ?? spots.usd, card: fresh?.[o.symbol] ?? spots.card };
          }
          const payQty = spots.usd ? usdcForMon(spots.usd.sqrt, amountIn) : 0n;
          const fit = fundPlan(o.symbol, 'USDC', {
            walletMon: walletBals?.mon ?? 0n,
            vaultMon: (bals?.mon ?? 0n) + (bals?.wmon ?? 0n),
            weth: heldCoins?.WETH ?? 0n,
            wbtc: heldCoins?.WBTC ?? 0n,
            usdc: bal,
            sizeMon: amountIn,
          });
          if (!fit.ok || fit.amountIn <= 0n) return fail('Not enough USDC for this MON size. Nothing was sent.');
          const paying = fit.amountIn < payQty ? fit.amountIn : payQty > 0n ? payQty : fit.amountIn;
          if (paying <= 0n || bal < paying) return fail('Not enough USDC for this MON size. Nothing was sent.');
          const mid = spots.usd ? monForUsdc(spots.usd.sqrt, paying) : 0n;
          const out = spots.card && mid > 0n ? qtyAtSpot((mid * 99n) / 100n, spots.card.sqrt, spots.card.mon) : 0n;
          if (out <= 0n) return fail('No pool price. Nothing was sent.');
          const allowed = await within(allowance(fast, usdc.address, acct), 400);
          if (allowed == null || allowed < paying) {
            setExecPhase('Approve');
            await p.send(p.wallet, { ...approveTx(usdc.address, paying), gas: 80_000n, quick: true });
          }
          setExecPhase('Sending');
          const tx = fundTx(acct, a, usdc, paying, out);
          const sent = await p.send(p.wallet, { to: tx.to, data: tx.data, gas: 420_000n, quick: true }) as { transactionHash?: Hex; status?: string; gasUsed?: bigint; effectiveGasPrice?: bigint };
          if (sent?.transactionHash) billWhenMined(directSpotReader(p.net.id, p.net.rpc), sent.transactionHash, sent);
          const planNow = planRef.current;
          const row: WalletFill = {
            id: `${o.id}-USDC-${Date.now()}`, symbol: o.symbol, idx: a.idx, qty: out.toString(), spent: paying.toString(),
            pay: 'USDC', hop: true, fee: a.fee, viaFee: 500,
            holdH: planNow.hold, lossPct: planNow.stop, targetPct: planNow.target, name: o.name, openedAt: Math.floor(Date.now() / 1000),
          };
          writeFills(acct, [row, ...readFills(acct)]);
          setWalletFills(readFills(acct));
          p.toast(`Entered ${o.symbol} with USDC.`, 'ok');
          note(o.id, 'Filled from USDC in your wallet. Close returns USDC.');
          setHits(n => n + 1);
          return { ok: true as const, text: 'Filled.' };
        }
        if (o.symbol === fund) return fail('That position is already this coin. Nothing was sent.');
        if (!p.account || !p.wallet) { p.openConnect(); return fail('Connect a wallet. Nothing was sent.'); }
        const fundAsset = assetBy(fund);
        if (!fundAsset) return fail('That coin is not on the book. Nothing was sent.');
        const acct = p.account;
        const bal = await within(tokenBalance(fast, fundAsset.address, acct), 700);
        if (bal == null || bal <= 0n) return fail(`No ${fund === 'WETH' ? 'wETH' : 'wBTC'} in the wallet. Nothing was sent.`);
        let spots = { fund: spotNow(fund), card: spotNow(o.symbol) };
        if (!spots.fund || !spots.card) {
          const fresh = await within(readSpots(fast, [fund, o.symbol]), 700);
          spots = { fund: fresh?.[fund] ?? spots.fund, card: fresh?.[o.symbol] ?? spots.card };
        }
        const sized = spots.fund ? qtyAtSpot(amountIn, spots.fund.sqrt, spots.fund.mon) : 0n;
        const fit = fundPlan(o.symbol, fund, {
          walletMon: walletBals?.mon ?? 0n,
          vaultMon: (bals?.mon ?? 0n) + (bals?.wmon ?? 0n),
          weth: fund === 'WETH' ? bal : (heldCoins?.WETH ?? 0n),
          wbtc: fund === 'WBTC' ? bal : (heldCoins?.WBTC ?? 0n),
          usdc: heldCoins?.USDCm ?? 0n,
          sizeMon: amountIn,
        });
        if (!fit.ok || fit.amountIn <= 0n) return fail(`Not enough ${fund === 'WETH' ? 'wETH' : 'wBTC'} for this MON size. Nothing was sent.`);
        const payQty = sized > 0n && bal >= sized ? sized : fit.amountIn;
        if (payQty <= 0n || bal < payQty) return fail(`Not enough ${fund === 'WETH' ? 'wETH' : 'wBTC'} for this MON size. Nothing was sent.`);
        const mid = spots.fund ? monWeiAtSpot(spots.fund.sqrt, spots.fund.mon, payQty) : amountIn;
        const out = spots.card && mid > 0n ? qtyAtSpot((mid * 99n) / 100n, spots.card.sqrt, spots.card.mon) : 0n;
        if (out <= 0n) return fail('No pool price. Nothing was sent.');
        const allowed = await within(allowance(fast, fundAsset.address, acct), 400);
        if (allowed == null || allowed < payQty) {
          setExecPhase('Approve');
          await p.send(p.wallet, { ...approveTx(fundAsset.address, payQty), gas: 80_000n, quick: true });
        }
        setExecPhase('Sending');
        const tx = fundTx(acct, a, fundAsset, payQty, out);
        const sent = await p.send(p.wallet, { to: tx.to, data: tx.data, gas: 420_000n, quick: true }) as { transactionHash?: Hex; status?: string; gasUsed?: bigint; effectiveGasPrice?: bigint };
        if (sent?.transactionHash) billWhenMined(directSpotReader(p.net.id, p.net.rpc), sent.transactionHash, sent);
        const planNow = planRef.current;
        const row: WalletFill = {
          id: `${o.id}-${fund}-${Date.now()}`, symbol: o.symbol, idx: a.idx, qty: out.toString(), spent: (mid > 0n ? mid : amountIn).toString(),
          pay: 'MON', hop: true, fee: a.fee, viaFee: fundAsset.fee,
          holdH: planNow.hold, lossPct: planNow.stop, targetPct: planNow.target, name: o.name, openedAt: Math.floor(Date.now() / 1000),
        };
        writeFills(acct, [row, ...readFills(acct)]);
        setWalletFills(readFills(acct));
        p.toast(`Entered ${o.symbol} with ${fund === 'WETH' ? 'wETH' : 'wBTC'}.`, 'ok');
        note(o.id, 'Filled from the wrapped coin in your wallet.');
        setHits(n => n + 1);
        return { ok: true as const, text: 'Filled.' };
      }
      if (box) {
        let vaultMon = await within(fast.getBalance({ address: box }), 450);
        if (vaultMon == null || vaultMon < amountIn) {
          const wrapped = await within(tokenBalance(fast, WMON, box).catch(() => 0n), 400);
          if (wrapped != null && wrapped >= amountIn) {
            await sendDesk(p.net, fast, { ...lockedUnwrap(box, wrapped), gas: 160_000n }, { receiptMs: 0, gasMs: 200 }).catch(() => undefined);
            for (let i = 0; i < 10 && (vaultMon == null || vaultMon < amountIn); i++) {
              await new Promise(r => setTimeout(r, 200));
              vaultMon = await fast.getBalance({ address: box }).catch(() => null);
            }
          }
        }
        if (vaultMon == null || vaultMon < amountIn) box = null;
      }
      if (!box) {
        if (!p.account || !p.wallet) { p.openConnect(); return fail('Connect a wallet. Nothing was sent.'); }
        const acct = p.account;
        const wallet = p.wallet;
        const payToken = payNow === 'USDC' ? USDC : WMON;
        const spot = payNow === 'USDC' ? null : spotNow(o.symbol);
        const spotOut = spot ? qtyAtSpot(amountIn, spot.sqrt, spot.mon) : 0n;
        const [quotedLive, have, allowed] = await Promise.all([
          spotOut > 0n ? Promise.resolve({ out: spotOut, fee: a.fee, hop: false, viaFee: a.fee }) : within(quoteBuy(fast, a, payNow, amountIn), 1_200),
          payNow === 'MON' ? within(fast.getBalance({ address: acct }), 600) : within(tokenBalance(fast, payToken, acct), 600),
          payNow === 'MON' ? Promise.resolve(amountIn) : allowance(fast, payToken, acct),
        ]);
        let quoted = quotedLive;
        if ((!quoted || quoted.out <= 0n) && payNow !== 'USDC') {
          const fresh = await within(readSpots(fast, [o.symbol]), 700);
          const s = fresh?.[o.symbol];
          const out = s ? qtyAtSpot(amountIn, s.sqrt, s.mon) : 0n;
          if (out > 0n) quoted = { out, fee: a.fee, hop: false, viaFee: a.fee };
        }
        if (!quoted || quoted.out <= 0n) return fail('No quote. Nothing was sent.');
        if (minOutOf(quoted.out) <= 0n) return fail('The swap has no minimum. Nothing was sent.');
        if (have != null && have < (payNow === 'MON' ? amountIn + GAS_RESERVE : amountIn)) return fail('The wallet does not cover this size. Nothing was sent.');
        setExecPhase('Approve in wallet');
        if (payNow !== 'MON' && allowed < amountIn) await p.send(wallet, { ...approveTx(payToken, amountIn), gas: 80_000n, quick: true });
        const tx = buyTx(acct, a, payNow, amountIn, quoted);
        const sent = await p.send(wallet, { to: tx.to, data: tx.data, value: tx.value, gas: 320_000n, quick: true }) as { transactionHash?: Hex; status?: string; gasUsed?: bigint; effectiveGasPrice?: bigint };
        if (sent?.transactionHash) billWhenMined(directSpotReader(p.net.id, p.net.rpc), sent.transactionHash, sent);
        const got = quoted.out;
        const planNow = planRef.current;
        const row: WalletFill = {
          id: `${o.id}-${Date.now()}`, symbol: o.symbol, idx: a.idx, qty: got.toString(), spent: amountIn.toString(),
          pay: payNow, hop: quoted.hop, fee: quoted.fee, viaFee: quoted.viaFee,
          holdH: planNow.hold, lossPct: planNow.stop, targetPct: planNow.target, name: o.name, openedAt: Math.floor(Date.now() / 1000),
        };
        writeFills(acct, [row, ...readFills(acct)]);
        setWalletFills(readFills(acct));
        p.toast(`Entered ${o.symbol}.`, 'ok');
        note(o.id, 'Filled in your wallet.');
        setHits(n => n + 1);
        return { ok: true as const, text: 'Filled.' };
      }
      const spot = spotNow(o.symbol);
      const spotOut = spot ? qtyAtSpot(amountIn, spot.sqrt, spot.mon) : 0n;
      const beforeP = tokenBalance(fast, a.address, box).catch(() => null);
      const quoted = spotOut > 0n ? null : await within(quoteBuy(fast, a, 'MON', amountIn), 800);
      const expected = quoted && quoted.out > 0n ? quoted.out : spotOut;
      if (expected <= 0n) return fail('No pool price. Nothing was sent.');
      const minOut = minOutOf(expected);
      if (minOut <= 0n) return fail('The swap has no minimum. Nothing was sent.');
      const sent = await sendDesk(p.net, fast, { ...lockedEntry(a, box, amountIn, minOut), gas: 550_000n }, { receiptMs: 0, gasMs: 400 });
      const planNow = planRef.current;
      const id = `${o.id}-${Date.now()}`;
      const row: WalletFill = {
        id, symbol: o.symbol, idx: a.idx, qty: expected.toString(), spent: amountIn.toString(),
        pay: 'MON', hop: quoted?.hop ?? false, fee: quoted?.fee ?? a.fee, viaFee: quoted?.viaFee ?? 500,
        holdH: planNow.hold, lossPct: planNow.stop, targetPct: planNow.target, name: o.name, openedAt: Math.floor(Date.now() / 1000),
      };
      writeFills(box, [row, ...readFills(box)]);
      setFills(readFills(box));
      setHits(n => n + 1);
      p.toast(`Entered ${o.symbol}. The MON stays in your vault.`, 'ok');
      note(o.id, 'Sent. The position is in your vault.');
      const booked = box;
      void (async () => {
        const before = await beforeP;
        try {
          const rc = await fast.waitForTransactionReceipt({ hash: sent.transactionHash, timeout: 8_000, pollingInterval: 250 });
          if (rc.status !== 'success') {
            writeFills(booked, readFills(booked).filter(x => x.id !== id));
            p.toast(`${o.symbol} did not land.`, 'bad');
            return;
          }
          const after = await tokenBalance(fast, a.address, booked).catch(() => 0n);
          if (before != null && after > before) {
            const got = recordedQty(after - before, expected);
            writeFills(booked, readFills(booked).map(x => x.id === id ? { ...x, qty: got.toString() } : x));
          }
        } catch { /* the quoted size stays until the receipt is seen */ }
      })();
      return { ok: true as const, text: 'Filled.' };
    } catch (e) {
      return fail(sendFault(e).text);
    } finally {
      entering.current = null;
      setBusy(b => (b === o.id ? null : b));
      setExecSym(null);
      setExecFund(null);
    }
  }, [p, walletBals, bals, heldCoins]);

  useEffect(() => bindOppEnter(o => { void enter(o); }), [enter]);

  useEffect(() => {
    if (!vault || p.net.id !== 143) return;
    let on = true;
    let spots: Awaited<ReturnType<typeof readSpots>> = {};
    const sellVault = async (f: WalletFill) => {
      const a = assetBy(f.symbol);
      const spot = spots[f.symbol];
      if (!a || !spot) return { ok: false, gone: false, text: 'No pool price. Nothing was sent.' };
      const lane = `${vault.toLowerCase()}:${f.symbol}`;
      if (!claimClose(lane)) return { ok: false, gone: false, text: 'Close already sending.' };
      if (selling.current.has(f.id)) { releaseClose(lane); return { ok: false, gone: false, text: 'Close already sending.' }; }
      selling.current.add(f.id);
      try {
        const qty = tradeQty(BigInt(f.qty), BigInt(f.spent), spot.sqrt, spot.mon);
        const worth = monWeiAtSpot(spot.sqrt, spot.mon, qty);
        if (qty <= 0n || worth <= 0n) return { ok: false, gone: false, text: 'Nothing to close. Nothing was sent.' };
        if (!exitWhy(f, worth, Date.now() / 1000)) return { ok: false, gone: false, text: 'The pool moved. Nothing was sent.' };
        const minOut = (worth * 5000n) / 10_000n;
        if (minOut <= 0n) return { ok: false, gone: false, text: 'The swap has no minimum. Nothing was sent.' };
        const fast = directSpotReader(p.net.id, p.net.rpc);
        await sendDesk(p.net, fast, { ...lockedSell(a, vault, qty, minOut), gas: 550_000n }, { receiptMs: 0, gasMs: 200 });
        void releaseVaultWmon(fast, vault, amount => sendDesk(p.net, fast, { ...lockedUnwrap(vault, amount), gas: 160_000n }, { receiptMs: 0, gasMs: 200 })).catch(() => undefined);
        return { ok: true, gone: true, text: 'Sold back to MON in your vault.' };
      } finally { selling.current.delete(f.id); releaseClose(lane); }
    };
    const tick = async () => {
      if (!on || closing.current || entering.current || document.visibilityState !== 'visible') return;
      closing.current = true;
      try {
        const rows = readFills(vault);
        spots = await readSpots(directSpotReader(p.net.id, p.net.rpc), rows.map(f => f.symbol)).catch(() => ({} as Awaited<ReturnType<typeof readSpots>>));
        const step = await runExitTick(rows, async f => {
          const spot = spots[f.symbol];
          if (!spot || f.pay === 'USDC') return null;
          const qty = tradeQty(BigInt(f.qty), BigInt(f.spent), spot.sqrt, spot.mon);
          if (qty <= 0n) return null;
          const back = monWeiAtSpot(spot.sqrt, spot.mon, qty);
          return back > 0n ? back : null;
        }, sellVault, Date.now() / 1000);
        if (!on || !step.action) return;
        if (step.action.kind === 'drop') { writeFills(vault, step.rows); return; }
        if (step.action.result.gone) writeFills(vault, step.rows);
        if (step.action.result.ok) { p.toast(`Closed ${rows.find(x => x.id === step.action!.id)?.symbol ?? ''}`.trim(), 'ok'); setClosedN(n => n + 1); }
      } catch (e) { note('exit', sendFault(e).text); }
      finally { closing.current = false; }
    };
    const t = setInterval(() => void tick(), 8_000);
    void tick();
    return () => { on = false; clearInterval(t); };
  }, [vault, p]);

  useEffect(() => {
    if (!auto || !vault || p.net.id !== 143 || payRef.current !== 'MON') return;
    const open = new Set([...fills, ...walletFills].map(f => f.symbol));
    const next = (lead ? stream.find(o => o.symbol === lead && o.focus && !open.has(o.symbol)) : undefined) ?? stream.find(o => o.focus && !open.has(o.symbol));
    if (!next || !bals) return;
    const need = toUnits(activeAmount(customRef.current, sizeRef.current), 18);
    if (need == null || (gasBal ?? 0n) < GAS_FLOAT / 2n || !deskCovers(bals.mon, need, 0n)) return;
    const last = tried.current.get(next.symbol) ?? 0;
    if (Date.now() - last < 20_000) return;
    tried.current.set(next.symbol, Date.now());
    void enter(next);
  }, [auto, vault, streamKey, fills, walletFills, bals, gasBal, enter, p.net.id, lead]);

  const DUST = 50_000_000_000_000_000n;
  const worthOf = (h: VaultHolding): bigint | null => {
    if (h.symbol === 'MON' || h.symbol === 'WMON') return h.amount;
    const spot = spotNow(h.symbol);
    if (!spot) return null;
    const v = monWeiAtSpot(spot.sqrt, spot.mon, h.amount);
    return v > 0n ? v : null;
  };
  const positions = (holds ?? []).map(h => ({ h, v: worthOf(h) })).filter(x => (x.v == null ? x.h.symbol !== 'MON' && x.h.symbol !== 'WMON' : x.v >= DUST));
  positions.sort((a, b) => {
    const av = a.v ?? 0n;
    const bv = b.v ?? 0n;
    return av === bv ? 0 : av > bv ? -1 : 1;
  });
  const bookMon = positions.reduce((s, x) => s + (x.v ?? 0n), 0n);

  const closeHolding = async (h: VaultHolding) => {
    if (busy) return;
    const id = `${h.vault}:${h.symbol}`;
    const lane = `${h.vault.toLowerCase()}:${h.symbol}`;
    if (!claimClose(lane)) { note('arm', 'Close already sending.'); return; }
    setBusy(id);
    try {
      const mine = !!desk && !!h.executor && h.executor.toLowerCase() === desk.toLowerCase();
      const a = assetBy(h.symbol);
      const fast = directSpotReader(p.net.id, p.net.rpc);
      if (mine && a) {
        const spot = spotNow(h.symbol) ?? (await readSpots(fast, [h.symbol]))[h.symbol];
        if (!spot) { note('arm', 'No pool price. Nothing was sent.'); return; }
        const minOut = minOutOf(monWeiAtSpot(spot.sqrt, spot.mon, h.amount));
        if (minOut <= 0n) { note('arm', 'The swap has no minimum. Nothing was sent.'); return; }
        await sendDesk(p.net, fast, { ...lockedSell(a, h.vault, h.amount, minOut), gas: 550_000n }, { receiptMs: 0, gasMs: 200 });
        p.toast(`Closed ${h.symbol}.`, 'ok');
      } else if (mine && h.symbol === 'WMON') {
        await sendDesk(p.net, fast, { ...lockedUnwrap(h.vault, h.amount), gas: 160_000n }, { receiptMs: 0, gasMs: 200 });
        p.toast('Unwrapped WMON.', 'ok');
      } else {
        if (!p.wallet || !p.account) { p.openConnect(); return; }
        if (!(await p.need())) return;
        const req = h.symbol === 'MON'
          ? { to: h.vault, data: encodeFunctionData({ abi: vaultCallAbi, functionName: 'withdraw', args: [p.account, h.amount] }), gas: 120_000n, quick: true as const }
          : { to: h.vault, data: encodeFunctionData({ abi: vaultCallAbi, functionName: 'withdrawToken', args: [h.symbol === 'WMON' ? WMON : a!.address, p.account, h.amount] }), gas: 140_000n, quick: true as const };
        await p.send(p.wallet, req);
        p.toast(`Returned ${h.symbol}.`, 'ok');
      }
      setHolds(xs => xs?.filter(x => !(x.vault === h.vault && x.symbol === h.symbol)) ?? xs);
    } catch (e) { note('arm', sendFault(e).text); }
    finally { releaseClose(lane); setBusy(b => (b === id ? null : b)); }
  };

  const rest = passing.filter(o => !cards.some(s => s.id === o.id));
  const unitLabel = unit;
  const pxOf = (sym: string) => px[sym];

  return (
    <section id="opportunities" data-testid="opp-stream" data-live={stream.length} className="relative scroll-mt-20 overflow-hidden rounded-3xl border border-white/10 bg-ink shadow-[0_0_80px_-36px_#836EF9]">
      <div className="h-px w-full bg-gradient-to-r from-transparent via-monad to-transparent" />
      <div className="grid gap-3 p-4 sm:p-5">
        <MarketHeat tape={fast} age={tapeAt == null ? null : Math.max(0, Math.round((Date.now() - tapeAt) / 1000))} />
        <div className="grid min-w-0 gap-2 rounded-3xl border border-white/10 bg-black/20 p-3" data-testid="opp-plan">
          <div className="flex min-w-0 items-baseline gap-2">
            <h3 className="min-w-0 flex-1 text-sm font-semibold text-zinc-50">Your exit</h3>
            <span className="shrink-0 font-mono text-[11px] text-zinc-500">{holdLabel(plan.hold)} · −{plan.stop}% · +{plan.target}%</span>
          </div>
          <div className="grid grid-cols-3 gap-1">
            {[0.25, 0.5, 1].map(h => (
              <button key={h} type="button" data-testid={`opp-plan-hold-${h}`} onClick={() => setPlan(s => ({ ...s, hold: h }))} className={`min-h-11 rounded-xl font-mono text-xs ${plan.hold === h ? 'bg-white text-zinc-950' : 'bg-white/5 text-zinc-200'}`}>{holdLabel(h)}</button>
            ))}
          </div>
          <div className="grid grid-cols-4 gap-1">
            {[0.8, 1.1, 1.5, 2.5].map(n => (
              <button key={n} type="button" onClick={() => setPlan(s => ({ ...s, stop: n }))} className={`min-h-11 rounded-xl font-mono text-xs ${plan.stop === n ? 'bg-rose-200 text-zinc-950' : 'bg-rose-500/10 text-rose-100'}`}>−{n}%</button>
            ))}
          </div>
          <div className="grid grid-cols-3 gap-1">
            {[1.6, 2.4, 3.5].map(n => (
              <button key={n} type="button" onClick={() => setPlan(s => ({ ...s, target: n }))} className={`min-h-11 rounded-xl font-mono text-xs ${plan.target === n ? 'bg-emerald-200 text-zinc-950' : 'bg-emerald-500/10 text-emerald-100'}`}>+{n}%</button>
            ))}
          </div>
          <p className="text-[11px] leading-4 text-zinc-500">Add Key with MON for HFT</p>
          {desk && (
            <div data-testid="trading-key" className="grid gap-1 rounded-2xl border border-white/10 bg-black/40 px-3 py-2.5">
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-[11px] uppercase tracking-wider text-zinc-500">Trading key</span>
                <span className="font-mono text-[11px] text-zinc-100">{gasBal == null ? '…' : `${keyMon(gasBal)} MON`}</span>
              </div>
              <button type="button" onClick={() => { void navigator.clipboard?.writeText(desk).then(() => p.toast('Trading key address copied.', 'ok')).catch(() => p.toast(desk, 'info')); }} className="truncate text-left font-mono text-[10px] text-white">{desk}</button>
            </div>
          )}
          <div className="flex min-w-0 gap-2">
            <button type="button" data-testid="opp-arm" disabled={busy === 'arm' || funded} onClick={() => void arm()} className="min-h-11 flex-1 rounded-2xl bg-monad px-3 text-sm font-semibold text-white disabled:opacity-50">{funded ? 'In your vault' : busy === 'arm' ? 'Arming…' : 'Arm into my vault'}</button>
            <button type="button" data-testid="opp-auto" onClick={() => { const n = !auto; setAuto(n); try { localStorage.setItem('pp.velocity.auto', n ? '1' : '0'); } catch { /* */ } }} className="min-h-11 rounded-2xl bg-white/10 px-3 text-sm font-medium text-zinc-100">{auto ? 'Auto on' : 'Auto off'}</button>
          </div>
          {desk && gasBal != null && tradingProfit(gasBal) > parseUnits('0.0001', 18) && (!deskOwner || !p.account || getAddress(deskOwner) === getAddress(p.account)) && (
            <button type="button" data-testid="opp-profit" disabled={busy === 'profit'} onClick={() => void (async () => {
              if (!p.account || gasBal == null) return;
              setBusy('profit');
              try {
                const got = await payTradingProfit(p.net, directSpotReader(p.net.id, p.net.rpc), p.account);
                setGasBal(b => (b != null && b > got ? b - got : b));
                p.toast(`Profit returned ${formatPay('MON', got)} MON.`, 'ok');
              } catch (e) { note('arm', sendFault(e).text); }
              finally { setBusy(null); }
            })()} className="flex min-h-12 w-full items-center justify-between rounded-2xl bg-white px-4 text-sm font-semibold text-zinc-950">
              <span>{busy === 'profit' ? 'Sending…' : 'Withdraw profit'}</span>
              <span className="font-mono text-xs">{keyMon(tradingProfit(gasBal))} MON</span>
            </button>
          )}
          {!!owned.length && (
            <div data-testid="opp-return">
              <button type="button" data-testid="opp-return-toggle" onClick={() => setShowReturn(v => !v)} className="flex min-h-12 w-full items-center justify-between rounded-2xl bg-white px-4 text-zinc-950">
                <span className="text-sm font-semibold">{showReturn ? 'Hide trades' : 'Close trades'}</span>
                <span className="grid h-7 min-w-7 place-items-center rounded-full bg-zinc-950 px-1.5 font-mono text-[11px] font-semibold text-white">{holds == null ? owned.length : positions.length}</span>
              </button>
              {showReturn && (
                <div className="mt-1.5 grid gap-1.5">
                  {holds == null && <p className="px-1 text-xs text-zinc-400">Reading each position…</p>}
                  {holds != null && positions.length === 0 && <p className="px-1 text-xs text-zinc-400">No position with a balance.</p>}
                  {positions.map(({ h, v }) => {
                    const id = `${h.vault}:${h.symbol}`;
                    const on = busy === id;
                    return (
                      <div key={id} className="flex min-h-12 items-center gap-2 rounded-2xl border border-white/15 px-3" data-testid="opp-position">
                        <span className="text-sm font-semibold text-white">{h.symbol}</span>
                        <span className="min-w-0 flex-1 truncate text-right font-mono text-xs text-zinc-100">{v == null ? '…' : `${formatPay('MON', v)} MON`}</span>
                        <button type="button" disabled={!!busy} onClick={() => void closeHolding(h)} className="relative min-h-9 overflow-hidden rounded-xl bg-white px-3 text-xs font-semibold text-zinc-950 disabled:opacity-50">
                          {on && <span className="pointer-events-none absolute inset-y-0 left-0 w-2/5 animate-[opp-sweep_0.7s_linear_infinite] bg-gradient-to-r from-transparent via-zinc-400/50 to-transparent" aria-hidden />}
                          <span className="relative">{on ? 'Closing…' : 'Close'}</span>
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
          {notes.arm && <p className="text-xs text-amber-200" data-testid="opp-arm-note">{notes.arm}</p>}
          {holds != null && positions.length > 0
            ? <p className="truncate font-mono text-[11px] text-zinc-500" data-testid="opp-desk">{positions.length} positions · {formatPay('MON', bookMon)} MON</p>
            : vault && bals && <p className="truncate font-mono text-[11px] text-zinc-500" data-testid="opp-desk">{vault.slice(0, 6)}…{vault.slice(-4)} · {formatPay('MON', bals.mon)} MON in the vault</p>}
        </div>

        <div className="flex min-w-0 items-center gap-2">
          <span className="relative flex h-2.5 w-2.5 shrink-0"><span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-60" /><span className="relative h-2.5 w-2.5 rounded-full bg-emerald-400" /></span>
          <h2 className="min-w-0 flex-1 text-lg font-semibold tracking-tight text-zinc-50">Opportunities</h2>
          <span className="shrink-0 font-mono text-[11px] text-zinc-500">{cards.filter(o => o.focus).length ? `${cards.filter(o => o.focus).length} called · ${cards.length} assets` : `${cards.length} live`} · <LiveAge at={tapeAt} /></span>
        </div>
        <div className="grid grid-cols-5 gap-1" data-testid="tier1">
          {(['MON', ...LIVE_ASSETS] as const).map(s => {
            const row = pxOf(s);
            const up = (row?.bps ?? 0) >= 0;
            return (
              <span key={s} className="min-w-0 rounded-2xl bg-emerald-400/15 px-2 py-1.5" data-testid={`tier-${s}`}>
                <span className="block text-[10px] font-semibold tracking-wide text-emerald-100">{s}</span>
                <span className="block truncate font-mono text-[11px] tabular-nums text-white">{row ? fmtPool(row.mon) : '…'}</span>
                <span className={`block font-mono text-[10px] tabular-nums ${row ? (up ? 'text-emerald-300' : 'text-rose-300') : 'text-zinc-500'}`}>{row ? `${up ? '+' : ''}${fmtBps(row.bps)}bp` : 'pool'}</span>
              </span>
            );
          })}
        </div>
        <p className="font-mono text-[10px] text-zinc-500" data-testid="tier-block">{head == null ? 'Reading the pool…' : `Pool block ${head.toLocaleString('en-GB')}`}</p>
        <div className="grid grid-cols-4 gap-1" data-testid="opp-report">
          {([['Prints', prints], ['Called', hits], ['Open', fills.length], ['Closed', closedN]] as const).map(([k, v]) => (
            <div key={k} className="min-w-0 rounded-2xl bg-white/[0.04] px-2 py-2">
              <div className="truncate text-[10px] uppercase tracking-[0.14em] text-zinc-500">{k}</div>
              <div className="font-mono text-xl font-semibold tabular-nums text-white">{v}</div>
            </div>
          ))}
        </div>
        <div className="grid grid-cols-4 gap-1" data-testid="opp-pay">
          <button type="button" data-testid="opp-pay-MON" onClick={() => setPay('MON')} className={`min-h-[4.5rem] rounded-2xl px-2 py-2 text-left ${pay === 'MON' ? 'bg-monad text-white' : 'bg-white/10 text-zinc-100'}`}>
            <span className="block text-[10px] font-semibold uppercase tracking-[0.14em] opacity-80">MON</span>
            <span className="mt-1 block truncate font-mono text-lg font-bold tabular-nums leading-none">{spendOf('MON') == null ? '…' : formatPay('MON', spendOf('MON')!)}</span>
          </button>
          {(['WBTC', 'WETH'] as const).map(symbol => {
            const a = assetBy(symbol);
            const held = heldCoins?.[symbol];
            return (
              <div key={symbol} data-testid={`opp-held-${symbol}`} className="min-h-[4.5rem] rounded-2xl bg-white/10 px-2 py-2 text-left text-zinc-100">
                <span className="block text-[10px] font-semibold uppercase tracking-[0.14em] opacity-80">{symbol === 'WBTC' ? 'wBTC' : 'wETH'}</span>
                <span className="mt-1 block truncate font-mono text-lg font-bold tabular-nums leading-none">{held == null || !a ? '…' : fmtHeld(held, a.decimals)}</span>
              </div>
            );
          })}
          <div data-testid="opp-held-USDC" className="min-h-[4.5rem] rounded-2xl bg-white/10 px-2 py-2 text-left text-zinc-100">
            <span className="block text-[10px] font-semibold uppercase tracking-[0.14em] opacity-80">USDC</span>
            <span className="mt-1 block truncate font-mono text-lg font-bold tabular-nums leading-none">{heldCoins?.USDCm == null ? '…' : fmtHeld(heldCoins.USDCm, 6)}</span>
          </div>
        </div>
        <label className="block rounded-2xl border border-white/10 bg-black/30 px-3 py-2">
          <span className="block text-[11px] uppercase tracking-[0.16em] text-zinc-500">Amount</span>
          <span className="flex items-baseline gap-2">
            <input data-testid="opp-size-custom" inputMode="decimal" value={custom || String(size)} onChange={e => { const v = sanitizeAmount(e.target.value); customRef.current = v; setCustom(v); }} className="w-full bg-transparent font-mono text-5xl font-semibold text-white outline-none" />
            <span className="font-mono text-sm text-violet-200">{unitLabel}</span>
          </span>
        </label>
        <input type="range" className="opp-range" min={0} max={1000} step={1} value={drag ?? slideT} onChange={e => slideTo(Number(e.target.value))} onPointerUp={() => setDrag(null)} />
        <div className="grid grid-cols-7 gap-1">
          {range.marks.map(n => (
            <button key={n} type="button" data-testid={`opp-size-${pay}-${n}`} onClick={() => pick(n)} className={`min-h-11 rounded-2xl font-mono text-[12px] ${!custom.trim() && size === n ? 'bg-white text-zinc-950' : 'bg-white/[0.05] text-zinc-200'}`}>{n}</button>
          ))}
        </div>
        {!book && <p className="flex items-center gap-2 text-sm text-zinc-400"><Loader2 className="h-4 w-4 animate-spin" />Reading the tape…</p>}
        <div className="grid gap-2">
          {cards.map(o => {
            const called = o.focus;
            const row = pxOf(o.symbol);
            const up = (row?.bps ?? 0) >= 0;
            const sizeMon = toUnits(activeAmount(custom, size), 18) ?? 0n;
            const book = {
              walletMon: walletBals?.mon ?? 0n,
              vaultMon: (bals?.mon ?? 0n) + (bals?.wmon ?? 0n),
              weth: heldCoins?.WETH ?? 0n,
              wbtc: heldCoins?.WBTC ?? 0n,
              usdc: heldCoins?.USDCm ?? 0n,
              sizeMon,
            };
            return (
              <div key={o.id} className={called ? 'rounded-2xl border border-white bg-white p-3 text-left text-zinc-950' : 'rounded-2xl border border-emerald-300/80 bg-emerald-400/[0.08] p-3 text-left'} data-testid={`opp-${o.symbol}`}>
                <span className="flex min-w-0 items-baseline gap-2">
                  {called && <span className="rounded-full bg-zinc-950 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-white">Called</span>}
                  <span className={`text-2xl font-semibold ${called ? '' : 'text-white'}`}>{o.symbol === 'USDCm' ? 'USDC' : o.symbol === 'WETH' ? 'wETH' : o.symbol === 'WBTC' ? 'wBTC' : o.symbol}</span>
                  <span className={`min-w-0 flex-1 truncate text-sm ${called ? 'text-zinc-600' : 'text-zinc-300'}`}>{o.name}</span>
                  {row && <span className={`shrink-0 font-mono text-[11px] tabular-nums ${called ? (up ? 'text-emerald-700' : 'text-rose-700') : (up ? 'text-emerald-300' : 'text-rose-300')}`}>{fmtPool(row.mon)} {up ? '+' : ''}{fmtBps(row.bps)}bp</span>}
                </span>
                <SignalMeter score={o.score} ink={called} />
                <span className={`mt-1 block text-xs leading-5 line-clamp-3 ${called ? 'text-zinc-600' : 'text-zinc-500'}`}>{trimWhy(o.why)}</span>
                <span className="mt-2 flex flex-wrap gap-1.5 font-mono text-[11px]">
                  <span className={called ? 'rounded-full bg-zinc-100 px-2 py-1' : 'rounded-full bg-white/5 px-2 py-1 text-zinc-200'}>Hold {holdLabel(plan.hold)}</span>
                  <span className={called ? 'rounded-full bg-rose-100 px-2 py-1 text-rose-800' : 'rounded-full bg-rose-500/10 px-2 py-1 text-rose-200'}>Stop −{plan.stop}%</span>
                  <span className={called ? 'rounded-full bg-emerald-100 px-2 py-1 text-emerald-800' : 'rounded-full bg-emerald-500/10 px-2 py-1 text-emerald-200'}>Target +{plan.target}%</span>
                  <span className={called ? 'rounded-full bg-zinc-100 px-2 py-1' : 'rounded-full bg-white/5 px-2 py-1 text-zinc-300'}>Cost ~{roundTripAt(o.symbol === 'USDCm' ? 'USDCm' : o.symbol === 'WBTC' ? 'WBTC' : o.symbol === 'cbBTC' ? 'cbBTC' : o.symbol === 'SOL' ? 'SOL' : 'WETH', notional, costPay).toFixed(2)}%</span>
                </span>
                <span className="mt-3 grid grid-cols-4 gap-1">
                  {(['MON', 'USDC', 'WETH', 'WBTC'] as const).map(fund => {
                    const ready = fundPlan(o.symbol, fund, book).ok;
                    const live = execSym === o.symbol && execFund === fund;
                    const label = fund === 'MON' ? 'MON' : fund === 'USDC' ? 'USDC' : fund === 'WETH' ? 'wETH' : 'wBTC';
                    return (
                      <button key={fund} type="button" disabled={!ready || !!execSym} onClick={() => { if (o.symbol !== lead) setLead(o.symbol); void enter(o, fund); }} data-testid={`opp-enter-${o.symbol}-${fund}`} className={`relative min-h-11 overflow-hidden rounded-xl text-sm font-semibold ${ready ? (called ? 'bg-zinc-950 text-white' : 'bg-monad text-white') : (called ? 'bg-zinc-200 text-zinc-400' : 'bg-white/5 text-zinc-500')}`}>
                        {live && <span className="pointer-events-none absolute inset-y-0 left-0 w-2/5 animate-[opp-sweep_0.9s_linear_infinite] bg-gradient-to-r from-transparent via-white/35 to-transparent" aria-hidden />}
                        <span className="relative">{live ? execPhase || '…' : label}</span>
                      </button>
                    );
                  })}
                </span>
                {notes[o.id] && <span className={`mt-2 block text-xs ${called ? 'text-zinc-600' : 'text-amber-100'}`}>{notes[o.id]}</span>}
              </div>
            );
          })}
          {more && rest.map(o => {
            const sizeMon = toUnits(activeAmount(custom, size), 18) ?? 0n;
            const book = {
              walletMon: walletBals?.mon ?? 0n,
              vaultMon: (bals?.mon ?? 0n) + (bals?.wmon ?? 0n),
              weth: heldCoins?.WETH ?? 0n,
              wbtc: heldCoins?.WBTC ?? 0n,
              usdc: heldCoins?.USDCm ?? 0n,
              sizeMon,
            };
            return (
            <div key={o.id} className="rounded-2xl border border-white/10 bg-white/[0.035] p-3 text-left" data-testid={`opp-more-${o.id}`}>
              <span className="flex min-w-0 items-baseline gap-2">
                <span className="text-2xl font-semibold text-white">{o.symbol}</span>
                <span className="min-w-0 flex-1 truncate text-sm text-zinc-300">{o.name}</span>
              </span>
              <span className="mt-1 block text-xs leading-5 text-zinc-500 line-clamp-2">{trimWhy(o.why)}</span>
              <span className="mt-3 grid grid-cols-4 gap-1">
                {(['MON', 'USDC', 'WETH', 'WBTC'] as const).map(fund => {
                  const ready = fundPlan(o.symbol, fund, book).ok;
                  const label = fund === 'MON' ? 'MON' : fund === 'USDC' ? 'USDC' : fund === 'WETH' ? 'wETH' : 'wBTC';
                  return (
                    <button key={fund} type="button" disabled={!ready || !!execSym} onClick={() => void enter(o, fund)} className={`min-h-11 rounded-xl text-sm font-semibold ${ready ? 'bg-monad text-white' : 'bg-white/5 text-zinc-500'}`}>{label}</button>
                  );
                })}
              </span>
            </div>
            );
          })}
        </div>
        {rest.length > 0 && (
          <button type="button" className="min-h-11 text-sm font-medium text-violet-200" onClick={() => setMore(v => !v)}>{more ? 'Show the clean cards' : `More · ${rest.length} templates`}</button>
        )}
        {!!fills.length && (
          <div className="grid gap-1.5" data-testid="opp-open">
            <p className="text-[10px] uppercase tracking-[0.14em] text-zinc-400">Open trades</p>
            {fills.map(f => (
              <div key={f.id} className="flex flex-wrap items-center gap-2 rounded-2xl border border-white/10 bg-white/[0.06] px-3 py-2.5 text-xs text-zinc-100">
                <span className="font-semibold text-white">{f.symbol}</span>
                <span className="font-mono text-zinc-200">{formatPay(f.pay, BigInt(f.spent))} {payLabel(f.pay)}</span>
                <span className={`font-mono ${marks[f.id] == null ? 'text-zinc-400' : marks[f.id] >= 0 ? 'text-emerald-300' : 'text-rose-300'}`}>{marks[f.id] == null ? 'marking' : `${marks[f.id] >= 0 ? '+' : ''}${marks[f.id].toFixed(2)}%`}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
