// Aggressive Momentum desk: re-score enabled assets about every 15s from hourly candles + a fresh X snapshot.
// It never broadcasts. A pass only opens the existing one-signature entry review (or tells you the keeper still runs ~15 min).
import { useEffect, useState } from 'react';
import { Loader2, Zap } from 'lucide-react';
import { Btn, Card, Pill } from './ui';
import { ENABLED, type Asset, type Candle } from '@/mona/lib/momentumCore';
import { loadCandles, loadFreshSentiment } from '@/mona/lib/momentumData';
import { AGGRESSIVE, evaluateAggressive, type SignalV2 } from '@/mona/lib/momentumV2';
import { usableSentiment, type SentSnapshot } from '@/mona/lib/sentiment';

const SCAN_MS = 15_000;
type Row = { a: Asset; sig: SignalV2; heat: number | null };

export function AggressiveDesk({ canSign, auto, paused, onTrade, onSetup }: {
  canSign: boolean; auto?: boolean; paused?: boolean; onTrade?: (symbol: string) => void; onSetup?: () => void;
}) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [sent, setSent] = useState<SentSnapshot | null>(null);
  const [scanned, setScanned] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let on = true;
    const candles = new Map<string, { at: number; cs: Candle[] }>();
    const load = async () => {
      try {
        const snap = await loadFreshSentiment();
        const now = Math.floor(Date.now() / 1000);
        const out: Row[] = [];
        for (const a of ENABLED()) {
          let hit = candles.get(a.symbol);
          if (!hit || Date.now() - hit.at > 5 * 60_000) {
            const cs = await loadCandles(`${a.symbol}-MON`, 2);
            hit = { at: Date.now(), cs }; candles.set(a.symbol, hit);
          }
          const sen = usableSentiment(snap, a.symbol, now);
          const sig = evaluateAggressive(hit.cs, now, null, sen);
          out.push({ a, sig, heat: sen ? +(sen.score * sen.confidence).toFixed(3) : null });
        }
        if (!on) return;
        setRows(out); setSent(snap); setScanned(now); setErr(null);
      } catch (e) { if (on) setErr(e instanceof Error ? e.message : 'scan failed'); }
    };
    void load();
    const t = setInterval(() => { if (document.visibilityState === 'visible') void load(); }, SCAN_MS);
    return () => { on = false; clearInterval(t); };
  }, []);
  const age = sent ? Math.max(0, Math.floor(Date.now() / 1000 - sent.generated)) : null;
  const ago = age == null ? 'no snapshot' : age < 90 ? `${age}s old` : age < 5400 ? `${Math.round(age / 60)} min old` : `${Math.round(age / 3600)} h old`;
  return (
    <Card className="grid gap-3" data-testid="m-aggressive">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Zap className="h-5 w-5 shrink-0 text-monad" />
        <h2 className="min-w-0 flex-1 text-lg font-semibold text-zinc-50">Aggressive desk</h2>
        <Pill tone="warn">High risk</Pill>
        <Pill tone={rows?.some(r => r.sig.pass) ? 'ok' : 'zinc'}>{rows?.some(r => r.sig.pass) ? 'Signal live' : 'Scanning'}</Pill>
      </div>
      <p className="text-sm text-zinc-300">High risk, high reward, not a forecast. X sentiment is the main weight. This page re-scores about every 15 seconds. A pass still needs your signature — nothing is sent on its own. Sentiment can be wrong, and exit prices are not guaranteed.</p>
      <p className="text-xs text-zinc-500" data-testid="m-aggressive-meta">X snapshot {ago}{sent ? ` · ${sent.source}` : ''}. Scan {scanned ? `${Math.max(0, Math.floor(Date.now() / 1000) - scanned)}s ago` : 'starting'}. Cooldown after an exit on this desk is {AGGRESSIVE.cooldownSec / 60} min, not 60. The GitHub keeper, if you authorised it, still runs about every 15 minutes and only buys when signal v2 passes.</p>
      {!rows && !err && <p className="flex items-center gap-2 text-sm text-zinc-400"><Loader2 className="h-4 w-4 animate-spin" />Scoring WETH, WBTC and cbBTC…</p>}
      {err && <p className="text-xs text-amber-200" data-testid="m-aggressive-err">{err}</p>}
      <div className="grid gap-2">
        {(rows ?? []).map(({ a, sig, heat }) => (
          <div key={a.symbol} className="grid min-w-0 gap-1 rounded-2xl border border-white/10 bg-black/20 p-3" data-testid={`m-aggr-${a.symbol}`} data-pass={String(sig.pass)}>
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <span className="font-semibold text-zinc-100">{a.symbol}</span>
              <Pill tone={sig.pass ? 'ok' : 'zinc'}>{sig.pass ? 'PASS' : 'WAIT'}</Pill>
              <span className="font-mono text-xs text-zinc-300">score {sig.composite.toFixed(3)}</span>
              <span className="text-xs text-zinc-500">{sig.regime}</span>
              <span className={`text-xs ${heat == null ? 'text-zinc-500' : heat >= 0 ? 'text-emerald-300' : 'text-rose-300'}`}>{heat == null ? 'X ignored' : `X ${heat >= 0 ? '+' : ''}${heat.toFixed(2)}`}</span>
            </div>
            <p className="text-xs text-zinc-400">{sig.why}</p>
            {sig.pass && canSign && !auto && <Btn kind="pri" className="mt-1 min-h-11" disabled={!!paused} onClick={() => onTrade?.(a.symbol)} data-testid={`m-aggr-trade-${a.symbol}`}>{paused ? 'Entries paused' : `Approve ${a.symbol} · 1 signature`}</Btn>}
            {sig.pass && auto && <p className="text-xs text-amber-200" data-testid={`m-aggr-keeper-${a.symbol}`}>The keeper is the executor, so this page cannot send the swap. It still runs about every 15 minutes, and only if signal v2 also passes. Revoke the keeper to sign aggressive entries yourself.</p>}
          </div>
        ))}
      </div>
      {!canSign && onSetup && <Btn kind="pri" onClick={onSetup} data-testid="m-aggr-setup">Set up Momentum to sign these</Btn>}
      {!canSign && !onSetup && <p className="text-xs text-zinc-500">Connect a wallet to sign an entry. The scan above is public and does not move funds.</p>}
    </Card>
  );
}
