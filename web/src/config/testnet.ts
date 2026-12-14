export const TESTNET_NETWORK_PASSPHRASE = "Test SDF Network ; September 2015";
export const TESTNET_SOROBAN_RPC_URL = "https://soroban-testnet.stellar.org";
export const TESTNET_HORIZON_URL = "https://horizon-testnet.stellar.org";
export const TESTNET_XLM_SAC_ID = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
export const TESTNET_EXPERT_BASE = "https://stellar.expert/explorer/testnet";
export const TESTNET_LAB_BASE = "https://lab.stellar.org";

export type ProofStepId = "T01" | "T02" | "T03" | "T04" | "T05" | "T06" | "T07" | "T08";

export interface ProofStepRecord {
  id: ProofStepId;
  label: string;
  capability: "CAP-84" | "CAP-87" | "CAP-88" | "x402" | "Guardrail";
  description: string;
  txHash: string | null;
  ledgerSeq: number | null;
  expectedOutcome: string;
  observedStatus: "PENDING_DEPLOY" | "CONFIRMED" | "REJECTED_AS_EXPECTED";
}

export interface OrbitGateRuntimeConfig {
  contractId: string;
  xlmSacId: string;
  rpcUrl: string;
  horizonUrl: string;
  networkPassphrase: string;
  defaultTenantId: bigint;
  defaultAgentAddress: string;
  defaultMerchantAddress: string;
  defaultOwnerAddress: string;
  defaultEscrowQuoteHash: string;
  deploymentSource: "docs_json" | "url_override" | "manual_override" | "awaiting_deploy";
  deployedAtUtc: string | null;
  proofs: ProofStepRecord[];
}

export interface RawDeploymentJson {
  contract_id?: string;
  contractId?: string;
  vault_id?: string;
  vault_contract_id?: string;
  xlm_sac_id?: string;
  xlmSacId?: string;
  token_id?: string;
  token?: string;
  rpc_url?: string;
  horizon_url?: string;
  network_passphrase?: string;
  deployed_at?: string;
  deployedAtUtc?: string;
  tenant_id?: string | number;
  tenantId?: string | number;
  owner?: string;
  agent?: string;
  merchant?: string;
  escrow_quote_hash?: string;
  escrowQuoteHash?: string;
  accounts?: {
    owner?: string;
    agent?: string;
    merchant?: string;
    new_owner?: string;
  };
  proofs?: Record<string, unknown> | Array<Record<string, unknown>>;
  transactions?: Record<string, unknown> | Array<Record<string, unknown>>;
}

const DEFAULT_PROOF_TEMPLATES: Omit<ProofStepRecord, "txHash" | "ledgerSeq" | "observedStatus">[] = [
  {
    id: "T01",
    label: "Deploy + Init Vault (CAP-87 PQ Root)",
    capability: "CAP-87",
    description: "Initialize vault with native XLM SAC and 1,952-byte FIPS 204 ML-DSA-65 root public key.",
    expectedOutcome: "VaultConfig created, pq_key_configured = true, rotation_nonce = 0",
  },
  {
    id: "T02",
    label: "CAP-84 Muxed Tenant Deposit (W...)",
    capability: "CAP-84",
    description: "Route 50 XLM deposit to W... MuxedAddress encoding (vault_id, tenant_id = 42).",
    expectedOutcome: "TenantBal(42) = 50.00 XLM, SAC balance matches with 0 stroop drift",
  },
  {
    id: "T03",
    label: "Upsert Agent Spending Mandate",
    capability: "x402",
    description: "Authorize agent with 5 XLM/call, 20 XLM/hour, 100 XLM lifetime, 30s escrow dispute window.",
    expectedOutcome: "Active OgMandate written to Persistent storage with merchant allowlist",
  },
  {
    id: "T04",
    label: "Happy-Path x402 API Settlement",
    capability: "x402",
    description: "Settle canonical SHA-256 x402 quote (2 XLM, nonce = 1) directly to allowlisted merchant.",
    expectedOutcome: "Merchant +2 XLM, TenantBal(42) = 48 XLM, OgSettleEvent emitted",
  },
  {
    id: "T05",
    label: "Negative Guardrails (Replay + Over-Cap + PQ Bit Flip)",
    capability: "Guardrail",
    description: "Probe replay nonce=1 (#1007), 15 XLM over-cap (#1009), and 1-bit ML-DSA-65 flip.",
    expectedOutcome: "All 3 invalid calls abort pre-transfer; balances unchanged",
  },
  {
    id: "T06",
    label: "Open CAP-88 Whole-Second Escrow",
    capability: "CAP-88",
    description: "Lock 3 XLM (nonce = 2) with whole-second deadline_s = now_s + escrow_dispute_s.",
    expectedOutcome: "TenantBal(42) = 45 XLM, total_escrowed = 3 XLM, OgEscrow = Open",
  },
  {
    id: "T07",
    label: "Escrow Release/Refund Partition + Conservation Audit",
    capability: "CAP-88",
    description: "Verify strict CAP-88 partition (release < deadline_s, refund >= deadline_s) and 0 stroop drift.",
    expectedOutcome: "total_escrowed = 0, SAC balance == tracked liabilities, Conservation PASS",
  },
  {
    id: "T08",
    label: "CAP-87 ML-DSA-65 Post-Quantum Owner Rotation",
    capability: "CAP-87",
    description: "Rotate vault owner using verified 3,309-byte FIPS 204 ML-DSA-65 signature.",
    expectedOutcome: "Owner rotated on-chain, rotation_nonce incremented 0 -> 1",
  },
];

// Automatically bundles docs/testnet_deployment.json once the contract pipeline writes it.
// Returns an empty object when the file is not present yet, without failing Vite or Vitest.
const deploymentModules = import.meta.glob<RawDeploymentJson>(
  "../../../docs/testnet_deployment.json",
  { eager: true, import: "default" }
);

function getBundledDeploymentJson(): RawDeploymentJson | null {
  const values = Object.values(deploymentModules);
  if (values.length === 0) {
    return null;
  }
  const candidate = values[0];
  return candidate && typeof candidate === "object" ? candidate : null;
}

function cleanString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function parseBigIntSafe(value: unknown, fallback: bigint): bigint {
  if (typeof value === "bigint") {
    return value >= 0n ? value : fallback;
  }
  if (typeof value === "number" && Number.isInteger(value) && value >= 0) {
    return BigInt(value);
  }
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    return BigInt(value.trim());
  }
  return fallback;
}

function extractProofEntry(
  raw: RawDeploymentJson | null,
  stepId: ProofStepId
): { txHash: string | null; ledgerSeq: number | null; rejectedExpected: boolean } {
  if (!raw) {
    return { txHash: null, ledgerSeq: null, rejectedExpected: false };
  }
  const source = raw.proofs ?? raw.transactions;
  if (!source) {
    return { txHash: null, ledgerSeq: null, rejectedExpected: false };
  }

  let entry: unknown = null;
  if (Array.isArray(source)) {
    entry = source.find((item) => {
      if (!item || typeof item !== "object") return false;
      const rec = item as Record<string, unknown>;
      const id = cleanString(rec.id ?? rec.step ?? rec.name).toUpperCase();
      return id === stepId;
    });
  } else if (typeof source === "object") {
    const map = source as Record<string, unknown>;
    entry = map[stepId] ?? map[stepId.toLowerCase()];
  }

  if (typeof entry === "string") {
    const hash = entry.trim();
    return {
      txHash: /^[0-9a-fA-F]{64}$/.test(hash) ? hash : null,
      ledgerSeq: null,
      rejectedExpected: false,
    };
  }

  if (entry && typeof entry === "object") {
    const rec = entry as Record<string, unknown>;
    const rawHash = cleanString(rec.tx_hash ?? rec.txHash ?? rec.hash);
    const txHash = /^[0-9a-fA-F]{64}$/.test(rawHash) ? rawHash : null;
    const rawLedger = rec.ledger ?? rec.ledger_seq ?? rec.ledgerSeq;
    const ledgerSeq =
      typeof rawLedger === "number" && Number.isInteger(rawLedger) && rawLedger > 0
        ? rawLedger
        : typeof rawLedger === "string" && /^\d+$/.test(rawLedger)
          ? Number(rawLedger)
          : null;
    const statusText = cleanString(rec.status ?? rec.outcome).toUpperCase();
    const rejectedExpected =
      statusText.includes("REJECT") || statusText.includes("ABORT") || statusText.includes("PASS_NEG");
    return { txHash, ledgerSeq, rejectedExpected };
  }

  return { txHash: null, ledgerSeq: null, rejectedExpected: false };
}

export interface RuntimeOverrideParams {
  contractId?: string;
  agentAddress?: string;
  merchantAddress?: string;
  tenantId?: string;
  escrowQuoteHash?: string;
  source?: "url_override" | "manual_override";
}

export function parseUrlOverrides(search: string): RuntimeOverrideParams {
  const params = new URLSearchParams(search);
  const contractId = cleanString(params.get("contract") ?? params.get("vault"));
  const agentAddress = cleanString(params.get("agent"));
  const merchantAddress = cleanString(params.get("merchant"));
  const tenantId = cleanString(params.get("tenant"));
  const escrowQuoteHash = cleanString(params.get("escrow"));

  const hasAny = Boolean(contractId || agentAddress || merchantAddress || tenantId || escrowQuoteHash);
  return {
    contractId: contractId || undefined,
    agentAddress: agentAddress || undefined,
    merchantAddress: merchantAddress || undefined,
    tenantId: tenantId || undefined,
    escrowQuoteHash: escrowQuoteHash || undefined,
    source: hasAny ? "url_override" : undefined,
  };
}

export function resolveRuntimeConfig(
  overrides?: RuntimeOverrideParams,
  rawJsonOverride?: RawDeploymentJson | null
): OrbitGateRuntimeConfig {
  const raw = rawJsonOverride !== undefined ? rawJsonOverride : getBundledDeploymentJson();

  const bundledContract = cleanString(
    raw?.contract_id ?? raw?.contractId ?? raw?.vault_contract_id ?? raw?.vault_id
  );
  const bundledXlmSac = cleanString(raw?.xlm_sac_id ?? raw?.xlmSacId ?? raw?.token_id ?? raw?.token);
  const bundledAgent = cleanString(raw?.agent ?? raw?.accounts?.agent);
  const bundledMerchant = cleanString(raw?.merchant ?? raw?.accounts?.merchant);
  const bundledOwner = cleanString(raw?.owner ?? raw?.accounts?.owner);
  const bundledEscrow = cleanString(raw?.escrow_quote_hash ?? raw?.escrowQuoteHash);
  const bundledTenant = parseBigIntSafe(raw?.tenant_id ?? raw?.tenantId, 42n);

  const contractId = cleanString(overrides?.contractId) || bundledContract;
  const defaultAgentAddress = cleanString(overrides?.agentAddress) || bundledAgent;
  const defaultMerchantAddress = cleanString(overrides?.merchantAddress) || bundledMerchant;
  const defaultTenantId = parseBigIntSafe(overrides?.tenantId, bundledTenant);
  const defaultEscrowQuoteHash = cleanString(overrides?.escrowQuoteHash) || bundledEscrow;

  let deploymentSource: OrbitGateRuntimeConfig["deploymentSource"] = "awaiting_deploy";
  if (overrides?.source && (overrides.contractId || overrides.agentAddress || overrides.escrowQuoteHash)) {
    deploymentSource = overrides.source;
  } else if (bundledContract) {
    deploymentSource = "docs_json";
  }

  const proofs: ProofStepRecord[] = DEFAULT_PROOF_TEMPLATES.map((tpl) => {
    const found = extractProofEntry(raw, tpl.id);
    const observedStatus: ProofStepRecord["observedStatus"] = found.txHash
      ? "CONFIRMED"
      : found.rejectedExpected
        ? "REJECTED_AS_EXPECTED"
        : "PENDING_DEPLOY";
    return {
      ...tpl,
      txHash: found.txHash,
      ledgerSeq: found.ledgerSeq,
      observedStatus,
    };
  });

  return {
    contractId,
    xlmSacId: bundledXlmSac || TESTNET_XLM_SAC_ID,
    rpcUrl: cleanString(raw?.rpc_url) || TESTNET_SOROBAN_RPC_URL,
    horizonUrl: cleanString(raw?.horizon_url) || TESTNET_HORIZON_URL,
    networkPassphrase: cleanString(raw?.network_passphrase) || TESTNET_NETWORK_PASSPHRASE,
    defaultTenantId,
    defaultAgentAddress,
    defaultMerchantAddress,
    defaultOwnerAddress: bundledOwner,
    defaultEscrowQuoteHash,
    deploymentSource,
    deployedAtUtc: cleanString(raw?.deployed_at ?? raw?.deployedAtUtc) || null,
    proofs,
  };
}

export function stellarExpertContractUrl(contractId: string): string {
  return `${TESTNET_EXPERT_BASE}/contract/${encodeURIComponent(contractId)}`;
}

export function stellarExpertTxUrl(txHash: string): string {
  return `${TESTNET_EXPERT_BASE}/tx/${encodeURIComponent(txHash)}`;
}

export function stellarExpertAccountUrl(address: string): string {
  return `${TESTNET_EXPERT_BASE}/account/${encodeURIComponent(address)}`;
}

export function horizonTxUrl(txHash: string, horizonBase = TESTNET_HORIZON_URL): string {
  return `${horizonBase.replace(/\/$/, "")}/transactions/${encodeURIComponent(txHash)}`;
}

export function stellarLabContractUrl(contractId: string): string {
  return `${TESTNET_LAB_BASE}/smart-contracts/contract-explorer?$=network$id=testnet&label=Testnet&horizonUrl=https:////horizon-testnet.stellar.org&rpcUrl=https:////soroban-testnet.stellar.org&passphrase=Test%20SDF%20Network%20;%20September%202015;&smartContracts$explorer$contractId=${encodeURIComponent(contractId)};;`;
}
