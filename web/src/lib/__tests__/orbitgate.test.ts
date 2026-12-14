import { describe, expect, it } from "vitest";
import { StrKey } from "@stellar/stellar-sdk";
import {
  TESTNET_NETWORK_PASSPHRASE,
  TESTNET_XLM_SAC_ID,
  parseUrlOverrides,
  resolveRuntimeConfig,
  type RawDeploymentJson,
} from "../../config/testnet";
import {
  evaluateConservation,
  formatXlm,
  parseXlmToStroops,
} from "../conservation";
import { decodeSorobanError, OG_ERROR_CATALOG } from "../errors";
import {
  extractFreighterErrorMessage,
  isPopupRejectedError,
  validateTestnetPassphrase,
} from "../freighter";
import {
  MAX_U64,
  computeCanonicalQuoteHash,
  decodeMuxedVaultAddress,
  encodeMuxedVaultAddress,
} from "../protocol30";
import { pollTransactionStatus, type RawTxPollResponse } from "../txPoller";

describe("Freighter Testnet passphrase guard", () => {
  it("accepts exact Stellar Testnet passphrase", () => {
    const res = validateTestnetPassphrase(TESTNET_NETWORK_PASSPHRASE);
    expect(res.ok).toBe(true);
    expect(res.actual).toBe("Test SDF Network ; September 2015");
  });

  it("blocks Stellar Mainnet passphrase", () => {
    const res = validateTestnetPassphrase("Public Global Stellar Network ; September 2015");
    expect(res.ok).toBe(false);
    expect(res.message).toContain("Wrong Freighter network detected");
  });

  it("blocks empty or Futurenet passphrases", () => {
    expect(validateTestnetPassphrase("").ok).toBe(false);
    expect(validateTestnetPassphrase(null).ok).toBe(false);
    expect(validateTestnetPassphrase("Test SDF Future Network ; October 2022").ok).toBe(false);
  });

  it("detects popup rejection and extracts Freighter API error objects cleanly", () => {
    expect(isPopupRejectedError("User declined access")).toBe(true);
    expect(isPopupRejectedError("Transaction rejected by user")).toBe(true);
    expect(isPopupRejectedError("Network timeout")).toBe(false);
    expect(extractFreighterErrorMessage({ code: -4, message: "User declined" })).toBe(
      "User declined"
    );
  });
});

describe("Vault conservation invariant math", () => {
  it("returns PASS with 0 stroop drift when totals and SAC balance match exactly", () => {
    const res = evaluateConservation(
      {
        totalDeposited: 500_000_000n,
        totalTenantBalance: 450_000_000n,
        totalEscrowed: 30_000_000n,
        totalSettled: 20_000_000n,
        totalWithdrawn: 0n,
      },
      480_000_000n
    );
    expect(res.status).toBe("PASS");
    expect(res.accountingDrift).toBe(0n);
    expect(res.solvencySurplus).toBe(0n);
    expect(res.badgeText).toBe("Conservation PASS: 0 stroop drift");
  });

  it("returns SURPLUS_OK when direct SAC surplus exists with zero accounting drift", () => {
    const res = evaluateConservation(
      {
        totalDeposited: 500_000_000n,
        totalTenantBalance: 480_000_000n,
        totalEscrowed: 0n,
        totalSettled: 20_000_000n,
        totalWithdrawn: 0n,
      },
      510_000_000n
    );
    expect(res.status).toBe("SURPLUS_OK");
    expect(res.accountingDrift).toBe(0n);
    expect(res.solvencySurplus).toBe(30_000_000n);
  });

  it("flags DRIFT_ALERT on accounting drift or SAC insolvency", () => {
    const drift = evaluateConservation(
      {
        totalDeposited: 500_000_000n,
        totalTenantBalance: 470_000_000n,
        totalEscrowed: 0n,
        totalSettled: 20_000_000n,
        totalWithdrawn: 0n,
      },
      470_000_000n
    );
    expect(drift.status).toBe("DRIFT_ALERT");
    expect(drift.accountingDrift).toBe(10_000_000n);

    const insolvent = evaluateConservation(
      {
        totalDeposited: 500_000_000n,
        totalTenantBalance: 480_000_000n,
        totalEscrowed: 0n,
        totalSettled: 20_000_000n,
        totalWithdrawn: 0n,
      },
      479_999_999n
    );
    expect(insolvent.status).toBe("DRIFT_ALERT");
    expect(insolvent.solvencySurplus).toBe(-1n);
  });

  it("fails closed to UNVERIFIED when live RPC values are missing", () => {
    const res = evaluateConservation(null, null);
    expect(res.status).toBe("UNVERIFIED");
    expect(res.badgeText).toContain("UNVERIFIED");
  });

  it("formats and parses XLM stroop amounts accurately", () => {
    expect(formatXlm(500_000_000n, 2)).toBe("50.00");
    expect(formatXlm(12_345_678_901n, 7)).toBe("1,234.5678901");
    expect(parseXlmToStroops("2.5")).toBe(25_000_000n);
    expect(parseXlmToStroops("0.0000001")).toBe(1n);
    expect(parseXlmToStroops("0")).toBeNull();
    expect(parseXlmToStroops("-5")).toBeNull();
    expect(parseXlmToStroops("1.12345678")).toBeNull();
  });
});

describe("3-state Soroban transaction finality polling", () => {
  const noSleep = async () => Promise.resolve();

  it("transitions cleanly through NOT_FOUND -> PENDING -> SUCCESS", async () => {
    const sequence: RawTxPollResponse[] = [
      { status: "NOT_FOUND" },
      { status: "NOT_FOUND" },
      { status: "PENDING" },
      { status: "SUCCESS", ledger: 6_250_012 },
    ];
    let idx = 0;
    const seen: string[] = [];

    const result = await pollTransactionStatus(
      "a".repeat(64),
      async () => sequence[Math.min(idx++, sequence.length - 1)],
      {
        maxAttempts: 6,
        intervalMs: 1,
        sleep: noSleep,
        onPhaseChange: (phase) => seen.push(phase),
      }
    );

    expect(result.status).toBe("SUCCESS");
    expect(result.ledger).toBe(6_250_012);
    expect(result.attempts).toBe(4);
    expect(result.transitions).toEqual(["NOT_FOUND", "PENDING", "SUCCESS"]);
    expect(seen).toContain("NOT_FOUND");
    expect(seen).toContain("PENDING");
    expect(seen[seen.length - 1]).toBe("SUCCESS");
  });

  it("transitions to FAILED and preserves on-chain error message", async () => {
    const sequence: RawTxPollResponse[] = [
      { status: "NOT_FOUND" },
      { status: "FAILED", ledger: 6_250_020, errorMessage: "Error(Contract, #1007)" },
    ];
    let idx = 0;

    const result = await pollTransactionStatus(
      "b".repeat(64),
      async () => sequence[Math.min(idx++, sequence.length - 1)],
      { maxAttempts: 5, intervalMs: 1, sleep: noSleep }
    );

    expect(result.status).toBe("FAILED");
    expect(result.ledger).toBe(6_250_020);
    expect(result.transitions).toEqual(["NOT_FOUND", "FAILED"]);
    expect(result.errorMessage).toContain("#1007");
  });

  it("transitions to TIMEOUT cleanly when maxAttempts are exhausted", async () => {
    const result = await pollTransactionStatus(
      "c".repeat(64),
      async () => ({ status: "NOT_FOUND" }),
      { maxAttempts: 3, intervalMs: 1, sleep: noSleep }
    );

    expect(result.status).toBe("TIMEOUT");
    expect(result.attempts).toBe(3);
    expect(result.transitions).toEqual(["NOT_FOUND", "PENDING", "TIMEOUT"]);
  });
});

describe("Soroban & OrbitGate error-code decoding", () => {
  it("decodes every registered OgError code 1001..1027", () => {
    for (const codeStr of Object.keys(OG_ERROR_CATALOG)) {
      const code = Number(codeStr);
      const decoded = decodeSorobanError(`HostError: Error(Contract, #${code})`);
      expect(decoded.code).toBe(code);
      expect(decoded.name).toBe(OG_ERROR_CATALOG[code].name);
    }
  });

  it("decodes replay (#1007), over-cap (#1009), and CAP-87 ML-DSA-65 crypto traps", () => {
    const replay = decodeSorobanError("HostError: Error(Contract, #1007)");
    expect(replay.code).toBe(1007);
    expect(replay.name).toBe("NonceReplayed");

    const overCap = decodeSorobanError("HostError: Error(Contract, #1009)");
    expect(overCap.code).toBe(1009);
    expect(overCap.name).toBe("PerCallCapExceeded");

    const pqFlip = decodeSorobanError(
      "HostError: Error(Crypto, InvalidInput) Event log: ml_dsa_65_verify failed"
    );
    expect(pqFlip.code).toBeNull();
    expect(pqFlip.name).toBe("CryptoInvalidInput");
    expect(pqFlip.category).toBe("CAP-87 PQ Crypto");
  });
});

describe("Protocol 30 CAP-84 muxed addressing, quote hashing, and config resolution", () => {
  it("round-trips CAP-84 W... muxed addresses for tenant 0, 42, and MAX_U64", () => {
    for (const tenantId of [0n, 42n, MAX_U64]) {
      const muxed = encodeMuxedVaultAddress(TESTNET_XLM_SAC_ID, tenantId);
      expect(muxed.startsWith("W")).toBe(true);
      expect(StrKey.isValidMuxedContract(muxed)).toBe(true);

      const decoded = decodeMuxedVaultAddress(muxed);
      expect(decoded.contractId).toBe(TESTNET_XLM_SAC_ID);
      expect(decoded.tenantId).toBe(tenantId);
    }
  });

  it("computes deterministic canonical OG_X402_QUOTE_V1 SHA-256 quote hashes", async () => {
    const agent = StrKey.encodeEd25519PublicKey(new Uint8Array(32).fill(1));
    const merchant = StrKey.encodeEd25519PublicKey(new Uint8Array(32).fill(2));

    const baseInput = {
      networkPassphrase: TESTNET_NETWORK_PASSPHRASE,
      contractId: TESTNET_XLM_SAC_ID,
      agentAddress: agent,
      merchantAddress: merchant,
      amountStroops: 20_000_000n,
      nonce: 1n,
      expiresAtSec: 1_765_730_000n,
      resourceUri: "https://api.orbitgate.demo/v1/inference",
    };

    const h1 = await computeCanonicalQuoteHash(baseInput);
    const h2 = await computeCanonicalQuoteHash(baseInput);
    const hDiff = await computeCanonicalQuoteHash({ ...baseInput, nonce: 2n });

    expect(h1.quoteHashHex).toHaveLength(64);
    expect(h1.quoteHashHex).toBe(h2.quoteHashHex);
    expect(h1.quoteHashHex).not.toBe(hDiff.quoteHashHex);
  });

  it("merges bundled testnet_deployment.json and URL overrides cleanly", () => {
    const mockDeploy: RawDeploymentJson = {
      contract_id: TESTNET_XLM_SAC_ID,
      tenant_id: 42,
      proofs: {
        T01: { tx_hash: "1".repeat(64), ledger: 6_250_001 },
        T05: { status: "REJECTED_AS_EXPECTED" },
      },
    };
    const cfg = resolveRuntimeConfig(undefined, mockDeploy);
    expect(cfg.deploymentSource).toBe("docs_json");
    expect(cfg.contractId).toBe(TESTNET_XLM_SAC_ID);
    expect(cfg.proofs.find((p) => p.id === "T01")?.observedStatus).toBe("CONFIRMED");
    expect(cfg.proofs.find((p) => p.id === "T01")?.txHash).toBe("1".repeat(64));
    expect(cfg.proofs.find((p) => p.id === "T05")?.observedStatus).toBe("REJECTED_AS_EXPECTED");

    const urlOverrides = parseUrlOverrides(`?contract=${TESTNET_XLM_SAC_ID}&tenant=99`);
    const overridden = resolveRuntimeConfig(urlOverrides, null);
    expect(overridden.deploymentSource).toBe("url_override");
    expect(overridden.defaultTenantId).toBe(99n);
  });
});
