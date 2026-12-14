import {
  Account,
  Address,
  BASE_FEE,
  Contract,
  StrKey,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import type { OrbitGateRuntimeConfig } from "../config/testnet";
import {
  evaluateConservation,
  type ConservationResult,
  type VaultAccountingTotals,
} from "./conservation";
import { decodeSorobanError, type DecodedContractError } from "./errors";
import { signTxWithFreighter } from "./freighter";
import {
  bytesToHex,
  computeCanonicalQuoteHash,
  encodeMuxedVaultAddress,
  extractCap88Timing,
  hexToBytes,
  sha256Bytes,
  type Cap88HeaderTiming,
} from "./protocol30";
import {
  pollTransactionStatus,
  type RawTxPollResponse,
  type TxPollPhase,
  type TxPollResult,
} from "./txPoller";

// Deterministic read-only simulation account (32 zero bytes Ed25519 public key).
const READ_ONLY_SOURCE_ACCOUNT = StrKey.encodeEd25519PublicKey(new Uint8Array(32));

export interface OgVaultConfigView extends VaultAccountingTotals {
  owner: string;
  token: string;
  paused: boolean;
  rotationNonce: bigint;
  pqMandateNonce: bigint;
  pqKeyConfigured: boolean;
  totalRefunded: bigint;
}

export interface OgMandateView {
  agent: string;
  tenantId: bigint;
  perCallCap: bigint;
  windowCap: bigint;
  windowSec: bigint;
  lifetimeCap: bigint;
  windowSpent: bigint;
  windowStartSec: bigint;
  lifetimeSpent: bigint;
  allowedMerchants: string[];
  escrowDisputeSec: bigint;
  active: boolean;
}

export type OgEscrowStatusLabel = "Open" | "Released" | "Refunded" | "Unknown";

export interface OgEscrowView {
  quoteHashHex: string;
  tenantId: bigint;
  agent: string;
  merchant: string;
  amount: bigint;
  openedAtSec: bigint;
  deadlineSec: bigint;
  status: OgEscrowStatusLabel;
}

export interface OgOnChainConservationView {
  sacBalance: bigint;
  trackedLiabilities: bigint;
  unattributedSurplus: bigint;
  accountingBalanced: boolean;
  solvent: boolean;
}

export interface PqRootKeyInfo {
  configured: boolean;
  byteLength: number;
  sha256Hex: string | null;
}

export interface VaultEventItem {
  id: string;
  ledger: number;
  ledgerClosedAt: string;
  txHash: string;
  topic: string;
  summary: string;
  tenantId: bigint | null;
  amountStroops: bigint | null;
  attested: boolean | null;
}

export interface HorizonHealthView {
  reachable: boolean;
  protocolVersion: number | null;
  latestLedger: number | null;
  latencyMs: number | null;
  error: string | null;
}

export interface LiveVaultSnapshot {
  rpcStatus: "LIVE" | "AWAITING_CONTRACT" | "DEGRADED";
  fetchedAtIso: string;
  latencyMs: number;
  rpcHealthy: boolean;
  protocolVersion: string | null;
  latestLedgerSeq: number | null;
  latestLedgerCloseTime: string | null;
  cap88Timing: Cap88HeaderTiming | null;
  horizon: HorizonHealthView;
  contractId: string;
  xlmSacId: string;
  muxedDepositAddress: string | null;
  inspectedTenantId: bigint;
  inspectedAgentAddress: string;
  inspectedEscrowHash: string;
  config: OgVaultConfigView | null;
  sacBalanceStroops: bigint | null;
  onChainConservation: OgOnChainConservationView | null;
  conservation: ConservationResult;
  tenantBalanceStroops: bigint | null;
  pqRootKey: PqRootKeyInfo;
  mandate: OgMandateView | null;
  escrow: OgEscrowView | null;
  recentEvents: VaultEventItem[];
  diagnostics: string[];
}

export interface OgQuoteParams {
  quoteHashBytes: Uint8Array;
  merchantAddress: string;
  amountStroops: bigint;
  nonce: bigint;
  expiresAtSec: bigint;
  resourceUriHashBytes: Uint8Array;
}

export interface SimulationOutcome {
  ok: boolean;
  minResourceFee: string | null;
  latestLedger: number | null;
  decodedError: DecodedContractError | null;
  rawError: string | null;
  returnSummary: string | null;
  simulatedAtMs: number;
}

export interface SubmitActionOutcome {
  ok: boolean;
  rejectedByUser: boolean;
  resimulatedCount: number;
  txHash: string | null;
  pollResult: TxPollResult | null;
  decodedError: DecodedContractError | null;
  message: string;
}

export type GuardrailProbeKind = "pq_bitflip" | "replay_nonce" | "over_cap";

export interface GuardrailProbeResult {
  kind: GuardrailProbeKind;
  title: string;
  expectedGuard: string;
  blockedAsExpected: boolean;
  decodedError: DecodedContractError | null;
  rawMessage: string;
  latencyMs: number;
}

function toBigInt(value: unknown, fallback = 0n): bigint {
  if (typeof value === "bigint") return value;
  if (typeof value === "number" && Number.isFinite(value)) return BigInt(Math.trunc(value));
  if (typeof value === "string" && /^-?\d+$/.test(value.trim())) return BigInt(value.trim());
  return fallback;
}

function toStringSafe(value: unknown): string {
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && "toString" in value) {
    return String(value);
  }
  return "";
}

function toBytes(value: unknown): Uint8Array | null {
  if (value instanceof Uint8Array) return value;
  if (Array.isArray(value)) return new Uint8Array(value);
  if (typeof value === "string" && /^[0-9a-fA-F]+$/.test(value)) {
    return hexToBytes(value);
  }
  return null;
}

function parseEscrowStatus(raw: unknown): OgEscrowStatusLabel {
  if (typeof raw === "string") {
    if (raw === "Open" || raw === "Released" || raw === "Refunded") return raw;
  }
  if (Array.isArray(raw) && typeof raw[0] === "string") {
    const tag = raw[0];
    if (tag === "Open" || tag === "Released" || tag === "Refunded") return tag;
  }
  if (raw && typeof raw === "object" && "tag" in raw) {
    const tag = String((raw as { tag?: unknown }).tag ?? "");
    if (tag === "Open" || tag === "Released" || tag === "Refunded") return tag;
  }
  return "Unknown";
}

export function buildOgQuoteScVal(quote: OgQuoteParams): xdr.ScVal {
  // Soroban struct maps must be sorted lexicographically by symbol key.
  const entries = [
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("amount"),
      val: nativeToScVal(quote.amountStroops, { type: "i128" }),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("expires_at_s"),
      val: nativeToScVal(quote.expiresAtSec, { type: "u64" }),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("merchant"),
      val: Address.fromString(quote.merchantAddress).toScVal(),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("nonce"),
      val: nativeToScVal(quote.nonce, { type: "u64" }),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("quote_hash"),
      val: xdr.ScVal.scvBytes(quote.quoteHashBytes),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("resource_uri_hash"),
      val: xdr.ScVal.scvBytes(quote.resourceUriHashBytes),
    }),
  ];
  return xdr.ScVal.scvMap(entries);
}

async function simulateReadOnlyVal(
  server: rpc.Server,
  networkPassphrase: string,
  contractId: string,
  method: string,
  args: xdr.ScVal[] = []
): Promise<{ ok: true; value: unknown; scVal: xdr.ScVal | null } | { ok: false; error: string }> {
  try {
    const dummySource = new Account(READ_ONLY_SOURCE_ACCOUNT, "0");
    const contract = new Contract(contractId);
    const tx = new TransactionBuilder(dummySource, {
      fee: BASE_FEE,
      networkPassphrase,
    })
      .addOperation(contract.call(method, ...args))
      .setTimeout(30)
      .build();

    const sim = await server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) {
      return { ok: false, error: sim.error };
    }
    if (!rpc.Api.isSimulationSuccess(sim) || !sim.result) {
      return { ok: false, error: "Simulation returned no retval." };
    }
    const scVal = sim.result.retval;
    const value = scVal.type === "scvVoid" ? null : scValToNative(scVal);
    return { ok: true, value, scVal };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

async function fetchHorizonRootHealth(horizonUrl: string): Promise<HorizonHealthView> {
  const t0 = performance.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const res = await fetch(horizonUrl, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });
    if (!res.ok) {
      return {
        reachable: false,
        protocolVersion: null,
        latestLedger: null,
        latencyMs: Math.round(performance.now() - t0),
        error: `HTTP ${res.status}`,
      };
    }
    const json = (await res.json()) as Record<string, unknown>;
    return {
      reachable: true,
      protocolVersion:
        typeof json.current_protocol_version === "number"
          ? json.current_protocol_version
          : null,
      latestLedger:
        typeof json.history_latest_ledger === "number"
          ? json.history_latest_ledger
          : null,
      latencyMs: Math.round(performance.now() - t0),
      error: null,
    };
  } catch (err) {
    const msg =
      err instanceof Error
        ? err.name === "AbortError"
          ? "timeout (>6s)"
          : err.message
        : String(err);
    return {
      reachable: false,
      protocolVersion: null,
      latestLedger: null,
      latencyMs: Math.round(performance.now() - t0),
      error: msg,
    };
  } finally {
    clearTimeout(timer);
  }
}

function decodeContractEvents(events: rpc.Api.EventResponse[]): VaultEventItem[] {
  return events
    .map((ev) => {
      let topicName = "event";
      let topicTenant: bigint | null = null;
      try {
        const decodedTopics = ev.topic.map((t) => scValToNative(t));
        if (decodedTopics.length > 0) {
          topicName = String(decodedTopics[0]);
        }
        if (topicName === "og_dep" && decodedTopics.length > 1) {
          topicTenant = toBigInt(decodedTopics[1], 0n);
        }
      } catch {
        topicName = "event";
      }

      let amountStroops: bigint | null = null;
      let attested: boolean | null = null;
      let summary = topicName;
      try {
        const val = scValToNative(ev.value);
        if (val && typeof val === "object") {
          const rec = val as Record<string, unknown>;
          if ("amount" in rec) {
            amountStroops = toBigInt(rec.amount, 0n);
          }
          if ("tenant_id" in rec && topicTenant === null) {
            topicTenant = toBigInt(rec.tenant_id, 0n);
          }
          if ("attested" in rec) {
            attested = Boolean(rec.attested);
          }
          if (topicName === "og_dep") {
            summary = `CAP-84 deposit tenant #${topicTenant?.toString() ?? "?"}${attested ? " (attested)" : ""}`;
          } else if (topicName === "og_settl") {
            summary = `x402 settlement nonce #${toBigInt(rec.nonce, 0n).toString()}`;
          } else if (topicName === "og_escr") {
            summary = `CAP-88 escrow ${parseEscrowStatus(rec.status)}`;
          } else if (topicName === "og_rot") {
            summary = `CAP-87 PQ owner rotation nonce #${toBigInt(rec.rotation_nonce, 0n).toString()}`;
          } else if (topicName === "og_mand") {
            summary = `Mandate updated${rec.pq_authorized ? " (ML-DSA-65)" : ""}`;
          } else if (topicName === "og_revk") {
            summary = "Mandate revoked";
          } else if (topicName === "og_wdrw") {
            summary = `Unused funds withdrawn (tenant #${topicTenant?.toString() ?? "?"})`;
          } else if (topicName === "og_init") {
            summary = `Vault initialized (PQ root=${Boolean(rec.pq_key_configured)})`;
          }
        }
      } catch {
        // Keep topic-only summary on unparseable custom payloads.
      }

      return {
        id: ev.id,
        ledger: ev.ledger,
        ledgerClosedAt: ev.ledgerClosedAt,
        txHash: ev.txHash,
        topic: topicName,
        summary,
        tenantId: topicTenant,
        amountStroops,
        attested,
      };
    })
    .reverse();
}

export interface SnapshotQuery {
  tenantId: bigint;
  agentAddress: string;
  escrowQuoteHash: string;
}

export async function fetchHorizonHealth(
  horizonUrl: string
): Promise<HorizonHealthView> {
  return fetchHorizonRootHealth(horizonUrl);
}

export async function fetchLiveVaultSnapshot(
  config: OrbitGateRuntimeConfig,
  query: SnapshotQuery
): Promise<LiveVaultSnapshot> {
  const t0 = performance.now();
  const diagnostics: string[] = [];
  const server = new rpc.Server(config.rpcUrl, { allowHttp: false });

  // Single fast Soroban RPC ledger call (proves health, protocol version, and CAP-88 header XDR).
  // Horizon is checked with a bounded budget so a slower Horizon response never delays RPC readback.
  const latestPromise = server.getLatestLedger();
  const horizonRace = Promise.race<HorizonHealthView>([
    fetchHorizonRootHealth(config.horizonUrl),
    new Promise<HorizonHealthView>((resolve) =>
      setTimeout(
        () =>
          resolve({
            reachable: false,
            protocolVersion: null,
            latestLedger: null,
            latencyMs: null,
            error: "syncing...",
          }),
        1400
      )
    ),
  ]);

  const [latestResult, horizonResult] = await Promise.allSettled([
    latestPromise,
    horizonRace,
  ]);

  const horizon: HorizonHealthView =
    horizonResult.status === "fulfilled"
      ? horizonResult.value
      : {
          reachable: false,
          protocolVersion: null,
          latestLedger: null,
          latencyMs: null,
          error: "Horizon check failed",
        };

  let rpcHealthy = false;
  let protocolVersion: string | null = null;
  let latestLedgerSeq: number | null = null;
  let latestLedgerCloseTime: string | null = null;
  let cap88Timing: Cap88HeaderTiming | null = null;

  if (latestResult.status === "fulfilled") {
    const latest = latestResult.value;
    rpcHealthy = latest.sequence > 0;
    protocolVersion = String(latest.protocolVersion);
    latestLedgerSeq = latest.sequence;
    latestLedgerCloseTime = latest.closeTime;
    try {
      if (latest.headerXdr) {
        cap88Timing = extractCap88Timing(latest.headerXdr);
      }
    } catch (err) {
      diagnostics.push(
        `CAP-88 header parse note: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  } else {
    diagnostics.push(
      `Soroban RPC getLatestLedger failed: ${latestResult.reason instanceof Error ? latestResult.reason.message : String(latestResult.reason)}`
    );
  }

  const contractId = config.contractId.trim();
  const hasValidContract = StrKey.isValidContract(contractId);
  const muxedDepositAddress = hasValidContract
    ? encodeMuxedVaultAddress(contractId, query.tenantId)
    : null;

  if (!rpcHealthy && latestLedgerSeq === null) {
    return {
      rpcStatus: "DEGRADED",
      fetchedAtIso: new Date().toISOString(),
      latencyMs: Math.round(performance.now() - t0),
      rpcHealthy: false,
      protocolVersion,
      latestLedgerSeq,
      latestLedgerCloseTime,
      cap88Timing,
      horizon,
      contractId,
      xlmSacId: config.xlmSacId,
      muxedDepositAddress,
      inspectedTenantId: query.tenantId,
      inspectedAgentAddress: query.agentAddress,
      inspectedEscrowHash: query.escrowQuoteHash,
      config: null,
      sacBalanceStroops: null,
      onChainConservation: null,
      conservation: evaluateConservation(null, null),
      tenantBalanceStroops: null,
      pqRootKey: { configured: false, byteLength: 0, sha256Hex: null },
      mandate: null,
      escrow: null,
      recentEvents: [],
      diagnostics,
    };
  }

  if (!hasValidContract) {
    diagnostics.push(
      "Awaiting deployed Testnet C... vault contract ID (bind via docs/testnet_deployment.json or the runtime contract override above)."
    );
    return {
      rpcStatus: "AWAITING_CONTRACT",
      fetchedAtIso: new Date().toISOString(),
      latencyMs: Math.round(performance.now() - t0),
      rpcHealthy,
      protocolVersion,
      latestLedgerSeq,
      latestLedgerCloseTime,
      cap88Timing,
      horizon,
      contractId,
      xlmSacId: config.xlmSacId,
      muxedDepositAddress: null,
      inspectedTenantId: query.tenantId,
      inspectedAgentAddress: query.agentAddress,
      inspectedEscrowHash: query.escrowQuoteHash,
      config: null,
      sacBalanceStroops: null,
      onChainConservation: null,
      conservation: evaluateConservation(null, null),
      tenantBalanceStroops: null,
      pqRootKey: { configured: false, byteLength: 0, sha256Hex: null },
      mandate: null,
      escrow: null,
      recentEvents: [],
      diagnostics,
    };
  }

  const validAgent =
    StrKey.isValidEd25519PublicKey(query.agentAddress.trim()) ||
    StrKey.isValidContract(query.agentAddress.trim());
  const validEscrowHash = /^[0-9a-fA-F]{64}$/.test(query.escrowQuoteHash.trim());

  const [
    cfgSim,
    sacBalSim,
    consSim,
    tenantBalSim,
    pqKeySim,
    mandateSim,
    escrowSim,
    eventsResult,
  ] = await Promise.all([
    simulateReadOnlyVal(server, config.networkPassphrase, contractId, "get_config"),
    simulateReadOnlyVal(server, config.networkPassphrase, config.xlmSacId, "balance", [
      Address.fromString(contractId).toScVal(),
    ]),
    simulateReadOnlyVal(server, config.networkPassphrase, contractId, "get_conservation"),
    simulateReadOnlyVal(server, config.networkPassphrase, contractId, "get_tenant_balance", [
      nativeToScVal(query.tenantId, { type: "u64" }),
    ]),
    simulateReadOnlyVal(server, config.networkPassphrase, contractId, "get_pq_pubkey"),
    validAgent
      ? simulateReadOnlyVal(server, config.networkPassphrase, contractId, "get_mandate", [
          Address.fromString(query.agentAddress.trim()).toScVal(),
        ])
      : Promise.resolve({ ok: true as const, value: null, scVal: null }),
    validEscrowHash
      ? simulateReadOnlyVal(server, config.networkPassphrase, contractId, "get_escrow", [
          xdr.ScVal.scvBytes(hexToBytes(query.escrowQuoteHash.trim())),
        ])
      : Promise.resolve({ ok: true as const, value: null, scVal: null }),
    latestLedgerSeq
      ? server
          .getEvents({
            startLedger: Math.max(1, latestLedgerSeq - 2000),
            filters: [{ type: "contract", contractIds: [contractId] }],
            limit: 25,
          })
          .then((r) => decodeContractEvents(r.events))
          .catch(() => [] as VaultEventItem[])
      : Promise.resolve([] as VaultEventItem[]),
  ]);

  let vaultConfig: OgVaultConfigView | null = null;
  if (cfgSim.ok && cfgSim.value && typeof cfgSim.value === "object") {
    const c = cfgSim.value as Record<string, unknown>;
    vaultConfig = {
      owner: toStringSafe(c.owner),
      token: toStringSafe(c.token),
      paused: Boolean(c.paused),
      rotationNonce: toBigInt(c.rotation_nonce, 0n),
      pqMandateNonce: toBigInt(c.pq_mandate_nonce, 0n),
      pqKeyConfigured: Boolean(c.pq_key_configured),
      totalDeposited: toBigInt(c.total_deposited, 0n),
      totalTenantBalance: toBigInt(c.total_tenant_balance, 0n),
      totalEscrowed: toBigInt(c.total_escrowed, 0n),
      totalSettled: toBigInt(c.total_settled, 0n),
      totalWithdrawn: toBigInt(c.total_withdrawn, 0n),
      totalRefunded: toBigInt(c.total_refunded, 0n),
    };
  } else if (!cfgSim.ok) {
    diagnostics.push(`get_config failed: ${decodeSorobanError(cfgSim.error).name} (${cfgSim.error})`);
  }

  let sacBalanceStroops: bigint | null = null;
  if (sacBalSim.ok && sacBalSim.value !== null && sacBalSim.value !== undefined) {
    sacBalanceStroops = toBigInt(sacBalSim.value, 0n);
  } else if (!sacBalSim.ok) {
    diagnostics.push(`XLM SAC balance read failed: ${sacBalSim.error}`);
  }

  let onChainConservation: OgOnChainConservationView | null = null;
  if (consSim.ok && consSim.value && typeof consSim.value === "object") {
    const s = consSim.value as Record<string, unknown>;
    onChainConservation = {
      sacBalance: toBigInt(s.sac_balance, 0n),
      trackedLiabilities: toBigInt(s.tracked_liabilities, 0n),
      unattributedSurplus: toBigInt(s.unattributed_surplus, 0n),
      accountingBalanced: Boolean(s.accounting_balanced),
      solvent: Boolean(s.solvent),
    };
  }

  let tenantBalanceStroops: bigint | null = null;
  if (tenantBalSim.ok && tenantBalSim.value !== null && tenantBalSim.value !== undefined) {
    tenantBalanceStroops = toBigInt(tenantBalSim.value, 0n);
  }

  let pqRootKey: PqRootKeyInfo = {
    configured: vaultConfig?.pqKeyConfigured ?? false,
    byteLength: 0,
    sha256Hex: null,
  };
  if (pqKeySim.ok && pqKeySim.value) {
    const pkBytes = toBytes(pqKeySim.value);
    if (pkBytes && pkBytes.byteLength > 0) {
      const fp = await sha256Bytes(pkBytes);
      pqRootKey = {
        configured: true,
        byteLength: pkBytes.byteLength,
        sha256Hex: bytesToHex(fp),
      };
    }
  }

  let mandate: OgMandateView | null = null;
  if (mandateSim.ok && mandateSim.value && typeof mandateSim.value === "object") {
    const m = mandateSim.value as Record<string, unknown>;
    const rawMerchants = Array.isArray(m.allowed_merchants) ? m.allowed_merchants : [];
    mandate = {
      agent: toStringSafe(m.agent),
      tenantId: toBigInt(m.tenant_id, 0n),
      perCallCap: toBigInt(m.per_call_cap, 0n),
      windowCap: toBigInt(m.window_cap, 0n),
      windowSec: toBigInt(m.window_s, 0n),
      lifetimeCap: toBigInt(m.lifetime_cap, 0n),
      windowSpent: toBigInt(m.window_spent, 0n),
      windowStartSec: toBigInt(m.window_start_s, 0n),
      lifetimeSpent: toBigInt(m.lifetime_spent, 0n),
      allowedMerchants: rawMerchants.map((addr) => toStringSafe(addr)),
      escrowDisputeSec: toBigInt(m.escrow_dispute_s, 0n),
      active: Boolean(m.active),
    };
  }

  let escrow: OgEscrowView | null = null;
  if (escrowSim.ok && escrowSim.value && typeof escrowSim.value === "object") {
    const e = escrowSim.value as Record<string, unknown>;
    const qhBytes = toBytes(e.quote_hash);
    escrow = {
      quoteHashHex: qhBytes ? bytesToHex(qhBytes) : query.escrowQuoteHash.trim(),
      tenantId: toBigInt(e.tenant_id, 0n),
      agent: toStringSafe(e.agent),
      merchant: toStringSafe(e.merchant),
      amount: toBigInt(e.amount, 0n),
      openedAtSec: toBigInt(e.opened_at_s, 0n),
      deadlineSec: toBigInt(e.deadline_s, 0n),
      status: parseEscrowStatus(e.status),
    };
  }

  const conservation = evaluateConservation(vaultConfig, sacBalanceStroops);
  const rpcStatus = vaultConfig ? "LIVE" : "DEGRADED";

  return {
    rpcStatus,
    fetchedAtIso: new Date().toISOString(),
    latencyMs: Math.round(performance.now() - t0),
    rpcHealthy,
    protocolVersion,
    latestLedgerSeq,
    latestLedgerCloseTime,
    cap88Timing,
    horizon,
    contractId,
    xlmSacId: config.xlmSacId,
    muxedDepositAddress,
    inspectedTenantId: query.tenantId,
    inspectedAgentAddress: query.agentAddress,
    inspectedEscrowHash: query.escrowQuoteHash,
    config: vaultConfig,
    sacBalanceStroops,
    onChainConservation,
    conservation,
    tenantBalanceStroops,
    pqRootKey,
    mandate,
    escrow,
    recentEvents: eventsResult,
    diagnostics,
  };
}

export async function simulateContractInvocation(
  config: OrbitGateRuntimeConfig,
  sourceAddress: string | null,
  method: string,
  args: xdr.ScVal[]
): Promise<SimulationOutcome> {
  const simulatedAtMs = Date.now();
  if (!StrKey.isValidContract(config.contractId)) {
    return {
      ok: false,
      minResourceFee: null,
      latestLedger: null,
      decodedError: null,
      rawError: "No valid Testnet C... vault contract ID is currently bound.",
      returnSummary: null,
      simulatedAtMs,
    };
  }

  const server = new rpc.Server(config.rpcUrl, { allowHttp: false });
  try {
    const account =
      sourceAddress && StrKey.isValidEd25519PublicKey(sourceAddress)
        ? await server.getAccount(sourceAddress)
        : new Account(READ_ONLY_SOURCE_ACCOUNT, "0");

    const contract = new Contract(config.contractId);
    const tx = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: config.networkPassphrase,
    })
      .addOperation(contract.call(method, ...args))
      .setTimeout(60)
      .build();

    const sim = await server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) {
      return {
        ok: false,
        minResourceFee: null,
        latestLedger: sim.latestLedger,
        decodedError: decodeSorobanError(sim.error),
        rawError: sim.error,
        returnSummary: null,
        simulatedAtMs,
      };
    }

    if (rpc.Api.isSimulationRestore(sim)) {
      return {
        ok: false,
        minResourceFee: sim.minResourceFee,
        latestLedger: sim.latestLedger,
        decodedError: decodeSorobanError("Error(Storage, MissingValue)"),
        rawError: "Archived ledger entries require Soroban state restoration before execution.",
        returnSummary: null,
        simulatedAtMs,
      };
    }

    let returnSummary = "OK (void)";
    if (sim.result?.retval && sim.result.retval.type !== "scvVoid") {
      try {
        const native = scValToNative(sim.result.retval);
        returnSummary = JSON.stringify(native, (_k, v) =>
          typeof v === "bigint" ? v.toString() : v instanceof Uint8Array ? bytesToHex(v) : v
        );
      } catch {
        returnSummary = "OK (ScVal returned)";
      }
    }

    return {
      ok: true,
      minResourceFee: sim.minResourceFee,
      latestLedger: sim.latestLedger,
      decodedError: null,
      rawError: null,
      returnSummary,
      simulatedAtMs,
    };
  } catch (err) {
    const rawError = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      minResourceFee: null,
      latestLedger: null,
      decodedError: decodeSorobanError(rawError),
      rawError,
      returnSummary: null,
      simulatedAtMs,
    };
  }
}

function isStaleOrRetryableSendError(message: string): boolean {
  return /TRY_AGAIN_LATER|tx_bad_seq|expired|stale|footprint|restore/i.test(message);
}

export async function submitContractInvocationWithFreighter(
  config: OrbitGateRuntimeConfig,
  signerAddress: string,
  method: string,
  args: xdr.ScVal[],
  onStatusUpdate?: (statusText: string, pollPhase?: TxPollPhase) => void
): Promise<SubmitActionOutcome> {
  if (!StrKey.isValidContract(config.contractId)) {
    return {
      ok: false,
      rejectedByUser: false,
      resimulatedCount: 0,
      txHash: null,
      pollResult: null,
      decodedError: null,
      message: "No valid Testnet C... vault contract ID is bound.",
    };
  }

  const server = new rpc.Server(config.rpcUrl, { allowHttp: false });
  const contract = new Contract(config.contractId);
  let resimulatedCount = 0;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      onStatusUpdate?.(
        attempt === 0
          ? `Simulating ${method} on Protocol 30 Testnet...`
          : `Stale simulation detected; refreshing sequence and re-simulating ${method}...`
      );

      const sourceAccount = await server.getAccount(signerAddress);
      const rawTx = new TransactionBuilder(sourceAccount, {
        fee: BASE_FEE,
        networkPassphrase: config.networkPassphrase,
      })
        .addOperation(contract.call(method, ...args))
        .setTimeout(90)
        .build();

      const simStartedAt = Date.now();
      const sim = await server.simulateTransaction(rawTx);
      if (rpc.Api.isSimulationError(sim)) {
        const decoded = decodeSorobanError(sim.error);
        return {
          ok: false,
          rejectedByUser: false,
          resimulatedCount,
          txHash: null,
          pollResult: null,
          decodedError: decoded,
          message: `Pre-flight simulation rejected (${decoded.name}): ${decoded.summary}`,
        };
      }

      if (!rpc.Api.isSimulationSuccess(sim)) {
        return {
          ok: false,
          rejectedByUser: false,
          resimulatedCount,
          txHash: null,
          pollResult: null,
          decodedError: decodeSorobanError("Simulation incomplete"),
          message: "Simulation returned a restore/incomplete state.",
        };
      }

      // Guard against stale simulations (> 8s elapsed before assembly).
      if (Date.now() - simStartedAt > 8000 && attempt === 0) {
        resimulatedCount += 1;
        continue;
      }

      const assembledTx = rpc.assembleTransaction(rawTx, sim).build();
      onStatusUpdate?.("Awaiting Testnet signature in Freighter popup (top-right)...");
      const signed = await signTxWithFreighter(
        assembledTx.toXDR(),
        signerAddress,
        config.networkPassphrase
      );

      if (!signed.ok || !signed.signedTxXdr) {
        return {
          ok: false,
          rejectedByUser: signed.rejected,
          resimulatedCount,
          txHash: null,
          pollResult: null,
          decodedError: null,
          message: signed.errorMessage ?? "Signing cancelled.",
        };
      }

      onStatusUpdate?.("Submitting signed transaction to Soroban Testnet RPC...");
      const signedTx = TransactionBuilder.fromXDR(
        signed.signedTxXdr,
        config.networkPassphrase
      );
      const sendRes = await server.sendTransaction(signedTx);

      if (sendRes.status === "ERROR" || sendRes.status === "TRY_AGAIN_LATER") {
        const errText = `${sendRes.status}: ${sendRes.errorResult?.toXDR("base64") ?? "RPC rejected sendTransaction"}`;
        if (attempt === 0 && isStaleOrRetryableSendError(errText)) {
          resimulatedCount += 1;
          continue;
        }
        const decoded = decodeSorobanError(errText);
        return {
          ok: false,
          rejectedByUser: false,
          resimulatedCount,
          txHash: sendRes.hash ?? null,
          pollResult: null,
          decodedError: decoded,
          message: `Submission failed (${sendRes.status}): ${decoded.summary}`,
        };
      }

      const txHash = sendRes.hash;
      onStatusUpdate?.(`Polling Testnet finality for ${txHash.slice(0, 12)}...`, "PENDING");

      const pollResult = await pollTransactionStatus(
        txHash,
        async (hash): Promise<RawTxPollResponse> => {
          const txResp = await server.getTransaction(hash);
          if (txResp.status === rpc.Api.GetTransactionStatus.SUCCESS) {
            return {
              status: "SUCCESS",
              ledger: txResp.ledger,
              returnValue: txResp.returnValue,
            };
          }
          if (txResp.status === rpc.Api.GetTransactionStatus.FAILED) {
            return {
              status: "FAILED",
              ledger: txResp.ledger,
              errorMessage: "On-chain transaction execution failed.",
            };
          }
          return { status: "NOT_FOUND" };
        },
        {
          maxAttempts: 24,
          intervalMs: 1500,
          timeoutMs: 36_000,
          onPhaseChange: (phase, pollAttempt) => {
            onStatusUpdate?.(
              `Finality poll #${pollAttempt}: ${phase} (${txHash.slice(0, 10)}...)`,
              phase
            );
          },
        }
      );

      if (pollResult.status === "SUCCESS") {
        return {
          ok: true,
          rejectedByUser: false,
          resimulatedCount,
          txHash,
          pollResult,
          decodedError: null,
          message: `Confirmed on Testnet ledger #${pollResult.ledger ?? "?"} (${pollResult.transitions.join(" -> ")}).`,
        };
      }

      return {
        ok: false,
        rejectedByUser: false,
        resimulatedCount,
        txHash,
        pollResult,
        decodedError: pollResult.errorMessage
          ? decodeSorobanError(pollResult.errorMessage)
          : null,
        message:
          pollResult.errorMessage ?? `Transaction ended with status ${pollResult.status}.`,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (attempt === 0 && isStaleOrRetryableSendError(msg)) {
        resimulatedCount += 1;
        continue;
      }
      return {
        ok: false,
        rejectedByUser: false,
        resimulatedCount,
        txHash: null,
        pollResult: null,
        decodedError: decodeSorobanError(msg),
        message: msg,
      };
    }
  }

  return {
    ok: false,
    rejectedByUser: false,
    resimulatedCount,
    txHash: null,
    pollResult: null,
    decodedError: null,
    message: "Transaction failed after stale-simulation retry.",
  };
}

export async function runNegativeGuardrailProbe(
  config: OrbitGateRuntimeConfig,
  kind: GuardrailProbeKind,
  context: {
    agentAddress: string;
    merchantAddress: string;
    ownerAddress: string;
    latestCloseSec: bigint;
  }
): Promise<GuardrailProbeResult> {
  const t0 = performance.now();
  const expiresAtSec = context.latestCloseSec + 300n;

  if (kind === "pq_bitflip") {
    const candidateOwner = StrKey.isValidEd25519PublicKey(context.ownerAddress)
      ? context.ownerAddress
      : READ_ONLY_SOURCE_ACCOUNT;
    // Construct a deterministic 3,309-byte FIPS 204 ML-DSA-65 signature buffer with bit 0 flipped.
    const tamperedSig = new Uint8Array(3309);
    tamperedSig[0] = 0x01;
    const sim = await simulateContractInvocation(config, null, "rotate_owner_pq", [
      Address.fromString(candidateOwner).toScVal(),
      nativeToScVal(expiresAtSec, { type: "u64" }),
      xdr.ScVal.scvBytes(tamperedSig),
    ]);
    const blocked = !sim.ok;
    return {
      kind,
      title: "CAP-87 1-Bit ML-DSA-65 Signature Flip",
      expectedGuard: "Error(Crypto, InvalidInput) host trap",
      blockedAsExpected: blocked,
      decodedError: sim.decodedError,
      rawMessage: sim.rawError ?? "Unexpectedly succeeded",
      latencyMs: Math.round(performance.now() - t0),
    };
  }

  const agent = StrKey.isValidEd25519PublicKey(context.agentAddress)
    ? context.agentAddress
    : READ_ONLY_SOURCE_ACCOUNT;
  const merchant = StrKey.isValidEd25519PublicKey(context.merchantAddress)
    ? context.merchantAddress
    : READ_ONLY_SOURCE_ACCOUNT;

  if (kind === "replay_nonce") {
    const computed = await computeCanonicalQuoteHash({
      networkPassphrase: config.networkPassphrase,
      contractId: config.contractId,
      agentAddress: agent,
      merchantAddress: merchant,
      amountStroops: 20_000_000n,
      nonce: 1n,
      expiresAtSec,
      resourceUri: "https://api.orbitgate.demo/v1/inference?probe=replay",
    });
    const quoteVal = buildOgQuoteScVal({
      quoteHashBytes: computed.quoteHashBytes,
      merchantAddress: merchant,
      amountStroops: 20_000_000n,
      nonce: 1n,
      expiresAtSec,
      resourceUriHashBytes: computed.resourceUriHashBytes,
    });
    const sim = await simulateContractInvocation(config, agent, "settle_x402", [
      Address.fromString(agent).toScVal(),
      quoteVal,
    ]);
    return {
      kind,
      title: "Replay Protection Probe (nonce = 1)",
      expectedGuard: "OgError #1007 (NonceReplayed)",
      blockedAsExpected: !sim.ok,
      decodedError: sim.decodedError,
      rawMessage: sim.rawError ?? "Unexpectedly succeeded",
      latencyMs: Math.round(performance.now() - t0),
    };
  }

  // kind === "over_cap" (15 XLM vs 5 XLM per-call mandate cap)
  const computed = await computeCanonicalQuoteHash({
    networkPassphrase: config.networkPassphrase,
    contractId: config.contractId,
    agentAddress: agent,
    merchantAddress: merchant,
    amountStroops: 150_000_000n,
    nonce: 900_001n,
    expiresAtSec,
    resourceUri: "https://api.orbitgate.demo/v1/inference?probe=overcap",
  });
  const quoteVal = buildOgQuoteScVal({
    quoteHashBytes: computed.quoteHashBytes,
    merchantAddress: merchant,
    amountStroops: 150_000_000n,
    nonce: 900_001n,
    expiresAtSec,
    resourceUriHashBytes: computed.resourceUriHashBytes,
  });
  const sim = await simulateContractInvocation(config, agent, "settle_x402", [
    Address.fromString(agent).toScVal(),
    quoteVal,
  ]);
  return {
    kind,
    title: "Over-Cap Spend Probe (15 XLM > 5 XLM Cap)",
    expectedGuard: "OgError #1009 (PerCallCapExceeded)",
    blockedAsExpected: !sim.ok,
    decodedError: sim.decodedError,
    rawMessage: sim.rawError ?? "Unexpectedly succeeded",
    latencyMs: Math.round(performance.now() - t0),
  };
}
