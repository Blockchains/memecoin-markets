/** EIP-6963 multi-injected-provider discovery + mobile wallet deep links. No WalletConnect: it needs a Reown project id (signup), which we don't use. */
export type Eip1193 = { request: (a: { method: string; params?: unknown[] | object }) => Promise<any>; on?: (e: string, f: (...a: any[]) => void) => void; removeListener?: (e: string, f: (...a: any[]) => void) => void };
export type WalletInfo = { uuid: string; name: string; icon: string; rdns: string };
export type Discovered = { info: WalletInfo; provider: Eip1193 };

export function discoverWallets(onChange: (list: Discovered[]) => void): () => void {
  const map = new Map<string, Discovered>();
  const publish = () => onChange([...map.values()]);
  const onAnnounce = (e: Event) => {
    const d = (e as CustomEvent).detail as Discovered; if (!d?.info?.uuid || !d.provider) return;
    if ([...map.values()].some(x => x.provider === d.provider || (x.info.rdns && x.info.rdns === d.info.rdns))) return;
    map.set(d.info.uuid, d); publish();
  };
  window.addEventListener('eip6963:announceProvider', onAnnounce);
  window.dispatchEvent(new Event('eip6963:requestProvider'));
  // Ask again on the next turn. Some wallets announce only after the first request has been heard.
  const again = setTimeout(() => window.dispatchEvent(new Event('eip6963:requestProvider')), 60);
  return () => { window.removeEventListener('eip6963:announceProvider', onAnnounce); clearTimeout(again); };
}

/** The single injected provider, if this page has one. Used so Connect can prompt inside the click. */
export function legacyInjected(): Discovered | null {
  const eth = (typeof window !== 'undefined' ? (window as any).ethereum : undefined) as Eip1193 | undefined;
  if (!eth?.request) return null;
  const name = (eth as any).isRabby ? 'Rabby' : (eth as any).isPhantom ? 'Phantom' : (eth as any).isCoinbaseWallet ? 'Coinbase Wallet' : (eth as any).isOkxWallet ? 'OKX Wallet' : (eth as any).isMetaMask ? 'MetaMask' : 'Browser wallet';
  const rdns = (eth as any).isRabby ? 'io.rabby' : (eth as any).isPhantom ? 'app.phantom' : (eth as any).isCoinbaseWallet ? 'com.coinbase.wallet' : (eth as any).isOkxWallet ? 'com.okex.wallet' : (eth as any).isMetaMask ? 'io.metamask' : 'legacy.injected';
  return { info: { uuid: 'legacy', name, icon: '', rdns }, provider: eth };
}

export const isMobile = () => typeof navigator !== 'undefined' && /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);

/** Official in-app-browser deep links (user must tap them; never auto-redirect). */
export function deepLinks(url: string) {
  const u = new URL(url); const bare = u.host + u.pathname + u.search; const enc = encodeURIComponent(url);
  const okx = `okx://wallet/dapp/url?dappUrl=${enc}`;
  const binanceDp = btoa(`/webview/webview?type=default&needLogin=false&url=${btoa(url)}`);
  return [
    { id: 'metamask', name: 'MetaMask', href: `https://link.metamask.io/dapp/${bare}`, doc: 'https://docs.metamask.io/metamask-connect/evm/guides/metamask-exclusive/use-deeplinks/' },
    { id: 'phantom', name: 'Phantom', href: `https://phantom.com/ul/browse/${enc}?ref=${encodeURIComponent(u.origin)}`, doc: 'https://docs.phantom.com/phantom-deeplinks/other-methods/browse' },
    { id: 'coinbase', name: 'Coinbase Wallet', href: `https://go.cb-w.com/dapp?cb_url=${enc}`, doc: 'https://docs.cdp.coinbase.com/' },
    { id: 'okx', name: 'OKX Wallet', href: `https://web3.okx.com/download?deeplink=${encodeURIComponent(okx)}`, doc: 'https://web3.okx.com/onchainos/docs/waas/app-universal-link' },
    { id: 'backpack', name: 'Backpack', href: `https://backpack.app/ul/v1/browse/${enc}?ref=${encodeURIComponent(u.origin)}`, doc: 'https://docs.backpack.app/deeplinks/other-methods/browse' },
    { id: 'trust', name: 'Trust Wallet', href: `https://link.trustwallet.com/open_url?coin_id=60&url=${enc}`, doc: 'https://developer.trustwallet.com/' },
    { id: 'bitget', name: 'Bitget Wallet', href: `https://bkcode.vip?action=DApp&url=${enc}`, doc: 'https://web3.bitget.com/docs/configuration/deeplink' },
    { id: 'imtoken', name: 'imToken', href: `imtokenv2://navigate/DappView?url=${enc}`, doc: 'https://support.token.im/' },
    { id: 'tokenpocket', name: 'TokenPocket', href: `tpdapp://open?params=${encodeURIComponent(JSON.stringify({ url, chain: 'ETH', source: 'MonadCash' }))}`, doc: 'https://help.tokenpocket.pro/developer-en/wallet/pull-up-wallet-with-deeplink' },
    { id: 'binance', name: 'Binance Wallet', href: `https://app.binance.com/en/web3wallet?_dp=${encodeURIComponent(binanceDp)}`, doc: 'https://developers.binance.com/docs/binance-w3w' },
    { id: 'mathwallet', name: 'MathWallet', href: `mathwallet://mathwallet.org?action=link&value=${enc}`, doc: 'https://blog.mathwallet.org/?p=3389' },
    { id: 'coin98', name: 'Coin98', href: `https://coin98.com/dapp/${u.host}/143`, doc: 'https://docs.coin98.com/developer-guide/deeplink' },
    { id: 'onto', name: 'ONTO', href: `https://link.onto.app/open_url?chain=eth&url=${enc}`, doc: 'https://docs.onto.app/deep-link' },
    { id: 'keplr', name: 'Keplr', href: `https://deeplink.keplr.app/web-browser?url=${enc}`, doc: 'https://docs.keplr.app/api/mobile/deeplink' },
  ];
}
export const INSTALL = [
  { name: 'MetaMask', href: 'https://metamask.io/download/' }, { name: 'Rabby', href: 'https://rabby.io/' }, { name: 'Phantom', href: 'https://phantom.com/download' },
  { name: 'Backpack', href: 'https://backpack.app/' }, { name: 'OKX Wallet', href: 'https://web3.okx.com/download' }, { name: 'Coinbase Wallet', href: 'https://www.coinbase.com/wallet/downloads' },
];
export const haptic = (ms = 8) => { try { (navigator as any).vibrate?.(ms); } catch { /* not supported */ } };
