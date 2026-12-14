import {
  getAddress,
  getNetworkDetails,
  isConnected,
  requestAccess,
  signTransaction,
} from "@stellar/freighter-api";
import { TESTNET_NETWORK_PASSPHRASE } from "../config/testnet";

export interface PassphraseGuardResult {
  ok: boolean;
  expected: string;
  actual: string;
  message: string;
}

export type FreighterConnectionStatus =
  | "idle"
  | "not_installed"
  | "locked"
  | "rejected"
  | "wrong_network"
  | "connected"
  | "error";

export interface FreighterWalletState {
  status: FreighterConnectionStatus;
  address: string | null;
  network: string | null;
  networkPassphrase: string | null;
  message: string | null;
}

export interface FreighterSignOutcome {
  ok: boolean;
  rejected: boolean;
  signedTxXdr: string | null;
  signerAddress: string | null;
  errorMessage: string | null;
}

export function extractFreighterErrorMessage(error: unknown): string {
  if (!error) return "";
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && "message" in error) {
    const msg = (error as { message?: unknown }).message;
    if (typeof msg === "string" && msg.length > 0) {
      return msg;
    }
  }
  return String(error);
}

export function isPopupRejectedError(message: string): boolean {
  return /reject|declin|cancel|denied|closed/i.test(message);
}

export function validateTestnetPassphrase(
  actualPassphrase: string | null | undefined,
  expectedPassphrase = TESTNET_NETWORK_PASSPHRASE
): PassphraseGuardResult {
  const actual = (actualPassphrase ?? "").trim();
  if (actual === expectedPassphrase) {
    return {
      ok: true,
      expected: expectedPassphrase,
      actual,
      message: "Freighter is locked to Stellar Testnet.",
    };
  }
  if (!actual) {
    return {
      ok: false,
      expected: expectedPassphrase,
      actual: "",
      message: `Freighter returned an empty network passphrase. Switch Freighter to Stellar Testnet ("${expectedPassphrase}").`,
    };
  }
  return {
    ok: false,
    expected: expectedPassphrase,
    actual,
    message: `Wrong Freighter network detected ("${actual}"). Switch to Stellar Testnet ("${expectedPassphrase}") before signing.`,
  };
}

export async function connectFreighterWallet(): Promise<FreighterWalletState> {
  try {
    const conn = await isConnected();
    if (conn.error || !conn.isConnected) {
      return {
        status: "not_installed",
        address: null,
        network: null,
        networkPassphrase: null,
        message:
          "Freighter browser extension was not detected. Zero-Login inspection remains fully active.",
      };
    }

    const access = await requestAccess();
    if (access.error) {
      const msg = extractFreighterErrorMessage(access.error);
      if (isPopupRejectedError(msg)) {
        return {
          status: "rejected",
          address: null,
          network: null,
          networkPassphrase: null,
          message: "Freighter connection request was rejected. UI state reset cleanly.",
        };
      }
      return {
        status: "error",
        address: null,
        network: null,
        networkPassphrase: null,
        message: `Freighter access failed: ${msg}`,
      };
    }

    const address = (access.address ?? "").trim();
    if (!address) {
      return {
        status: "locked",
        address: null,
        network: null,
        networkPassphrase: null,
        message:
          "Freighter returned an empty address (wallet is locked). Unlock Freighter and click Connect again.",
      };
    }

    const net = await getNetworkDetails();
    if (net.error) {
      return {
        status: "error",
        address,
        network: null,
        networkPassphrase: null,
        message: `Unable to read Freighter network details: ${extractFreighterErrorMessage(net.error)}`,
      };
    }

    const guard = validateTestnetPassphrase(net.networkPassphrase);
    if (!guard.ok) {
      return {
        status: "wrong_network",
        address,
        network: net.network || "UNKNOWN",
        networkPassphrase: net.networkPassphrase || "",
        message: guard.message,
      };
    }

    return {
      status: "connected",
      address,
      network: net.network || "TESTNET",
      networkPassphrase: net.networkPassphrase,
      message: null,
    };
  } catch (err) {
    const msg = extractFreighterErrorMessage(err);
    return {
      status: isPopupRejectedError(msg) ? "rejected" : "error",
      address: null,
      network: null,
      networkPassphrase: null,
      message: isPopupRejectedError(msg)
        ? "Freighter popup was dismissed. UI state reset cleanly."
        : `Freighter error: ${msg}`,
    };
  }
}

export async function probeFreighterSession(): Promise<FreighterWalletState> {
  try {
    const conn = await isConnected();
    if (conn.error || !conn.isConnected) {
      return {
        status: "idle",
        address: null,
        network: null,
        networkPassphrase: null,
        message: null,
      };
    }
    const addrRes = await getAddress();
    const address = (addrRes.address ?? "").trim();
    if (addrRes.error || !address) {
      return {
        status: "idle",
        address: null,
        network: null,
        networkPassphrase: null,
        message: null,
      };
    }
    const net = await getNetworkDetails();
    if (net.error) {
      return {
        status: "idle",
        address: null,
        network: null,
        networkPassphrase: null,
        message: null,
      };
    }
    const guard = validateTestnetPassphrase(net.networkPassphrase);
    if (!guard.ok) {
      return {
        status: "wrong_network",
        address,
        network: net.network || "UNKNOWN",
        networkPassphrase: net.networkPassphrase || "",
        message: guard.message,
      };
    }
    return {
      status: "connected",
      address,
      network: net.network || "TESTNET",
      networkPassphrase: net.networkPassphrase,
      message: null,
    };
  } catch {
    return {
      status: "idle",
      address: null,
      network: null,
      networkPassphrase: null,
      message: null,
    };
  }
}

export async function signTxWithFreighter(
  txXdr: string,
  address: string,
  expectedPassphrase = TESTNET_NETWORK_PASSPHRASE
): Promise<FreighterSignOutcome> {
  try {
    const net = await getNetworkDetails();
    if (net.error) {
      return {
        ok: false,
        rejected: false,
        signedTxXdr: null,
        signerAddress: null,
        errorMessage: `Freighter network check failed: ${extractFreighterErrorMessage(net.error)}`,
      };
    }

    const guard = validateTestnetPassphrase(net.networkPassphrase, expectedPassphrase);
    if (!guard.ok) {
      return {
        ok: false,
        rejected: false,
        signedTxXdr: null,
        signerAddress: null,
        errorMessage: guard.message,
      };
    }

    const signed = await signTransaction(txXdr, {
      networkPassphrase: expectedPassphrase,
      address,
    });

    if (signed.error) {
      const msg = extractFreighterErrorMessage(signed.error);
      const rejected = isPopupRejectedError(msg);
      return {
        ok: false,
        rejected,
        signedTxXdr: null,
        signerAddress: null,
        errorMessage: rejected
          ? "Signature rejected in Freighter popup. Action cancelled cleanly."
          : `Freighter signing error: ${msg}`,
      };
    }

    if (!signed.signedTxXdr) {
      return {
        ok: false,
        rejected: true,
        signedTxXdr: null,
        signerAddress: null,
        errorMessage: "Freighter returned an empty signed XDR.",
      };
    }

    return {
      ok: true,
      rejected: false,
      signedTxXdr: signed.signedTxXdr,
      signerAddress: signed.signerAddress || address,
      errorMessage: null,
    };
  } catch (err) {
    const msg = extractFreighterErrorMessage(err);
    const rejected = isPopupRejectedError(msg);
    return {
      ok: false,
      rejected,
      signedTxXdr: null,
      signerAddress: null,
      errorMessage: rejected
        ? "Signature popup was cancelled. Form state reset cleanly."
        : `Freighter signing exception: ${msg}`,
    };
  }
}
