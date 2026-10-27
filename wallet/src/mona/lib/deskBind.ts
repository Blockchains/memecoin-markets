import type { Address } from 'viem';

let bound: { vault: string; executor: string } | null = null;

/** Only a vault this key already executes may be sent to. Set after the owner check. */
export function bindDeskVault(vault: Address, executor: Address) {
  bound = { vault: vault.toLowerCase(), executor: executor.toLowerCase() };
}
export function clearDeskVault() { bound = null; }
export function boundDesk() { return bound; }
