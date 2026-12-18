/**
 * Test-wallet helpers: random mnemonic generation, cloning, marker addresses.
 */

import { MeshWallet, type YaciProvider } from "@meshsdk/core";
import * as bip39 from "bip39";

export interface TestWallet {
  wallet: MeshWallet;
  mnemonic: string[];
  address: string;
}

/** Creates a wallet from a fresh random 24-word mnemonic. */
export async function newTestWallet(provider: YaciProvider): Promise<TestWallet> {
  return walletFromMnemonic(provider, bip39.generateMnemonic(256).split(" "));
}

/**
 * Creates a wallet from an existing mnemonic.
 * In race mode we clone the funder's mnemonic so every racer holds a valid
 * signing key for the vault inputs while keeping independent (stale) UTxO
 * reads — that combination is the contention injection.
 */
export async function walletFromMnemonic(provider: YaciProvider, mnemonic: string[]): Promise<TestWallet> {
  const wallet = new MeshWallet({
    networkId: 0, // devnets use testnet address prefixes
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words: mnemonic },
  });
  await wallet.init();
  const address = await wallet.getChangeAddress();
  return { wallet, mnemonic, address };
}

/** Derives a fresh receive-only address (used as a racer's "marker" payout). */
export async function newMarkerAddress(provider: YaciProvider): Promise<string> {
  const tw = await newTestWallet(provider);
  return tw.address;
}
