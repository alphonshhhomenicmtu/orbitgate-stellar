export type OgErrorCategory =
  | "Vault State"
  | "Mandate Policy"
  | "Replay & Time"
  | "Escrow"
  | "CAP-84 Muxed"
  | "CAP-87 PQ Crypto"
  | "Authorization"
  | "Soroban Host";

export interface DecodedContractError {
  code: number | null;
  name: string;
  category: OgErrorCategory;
  summary: string;
  raw: string;
}

export interface OgErrorSpec {
  code: number;
  name: string;
  category: OgErrorCategory;
  summary: string;
}

export const OG_ERROR_CATALOG: Record<number, OgErrorSpec> = {
  1001: {
    code: 1001,
    name: "AlreadyInitialized",
    category: "Vault State",
    summary: "Vault configuration already exists in Instance storage.",
  },
  1002: {
    code: 1002,
    name: "VaultPaused",
    category: "Vault State",
    summary: "Vault is paused by the owner; settlements are halted.",
  },
  1003: {
    code: 1003,
    name: "MandateNotFound",
    category: "Mandate Policy",
    summary: "No active or historical spending mandate exists for this agent.",
  },
  1004: {
    code: 1004,
    name: "MandateRevoked",
    category: "Mandate Policy",
    summary: "Agent spending mandate was revoked by the vault owner.",
  },
  1005: {
    code: 1005,
    name: "InvalidAmount",
    category: "Vault State",
    summary: "Amount must be strictly greater than zero stroops.",
  },
  1006: {
    code: 1006,
    name: "MerchantNotAllowed",
    category: "Mandate Policy",
    summary: "Target merchant is not present in the mandate allowlist.",
  },
  1007: {
    code: 1007,
    name: "NonceReplayed",
    category: "Replay & Time",
    summary: "Quote nonce was already consumed in Temporary storage.",
  },
  1008: {
    code: 1008,
    name: "QuoteExpired",
    category: "Replay & Time",
    summary: "Whole-second ledger timestamp exceeded quote expires_at_s.",
  },
  1009: {
    code: 1009,
    name: "PerCallCapExceeded",
    category: "Mandate Policy",
    summary: "Quote amount exceeds the agent per-call spending ceiling.",
  },
  1010: {
    code: 1010,
    name: "WindowCapExceeded",
    category: "Mandate Policy",
    summary: "Cumulative window spend would exceed the rolling window cap.",
  },
  1011: {
    code: 1011,
    name: "LifetimeCapExceeded",
    category: "Mandate Policy",
    summary: "Cumulative spend would exceed the agent lifetime ceiling.",
  },
  1012: {
    code: 1012,
    name: "QuoteHashMismatch",
    category: "Replay & Time",
    summary: "Provided quote_hash does not match the canonical SHA-256 preimage.",
  },
  1013: {
    code: 1013,
    name: "InsufficientTenantBalance",
    category: "CAP-84 Muxed",
    summary: "Tenant balance in Persistent storage cannot cover this debit.",
  },
  1014: {
    code: 1014,
    name: "EscrowNotFound",
    category: "Escrow",
    summary: "No escrow record exists for the supplied quote hash.",
  },
  1015: {
    code: 1015,
    name: "EscrowNotOpen",
    category: "Escrow",
    summary: "Escrow already transitioned to Released or Refunded.",
  },
  1016: {
    code: 1016,
    name: "DisputeWindowActive",
    category: "Escrow",
    summary: "Refund blocked while now_s < deadline_s; escrow is still inside the release window.",
  },
  1017: {
    code: 1017,
    name: "DisputeWindowClosed",
    category: "Escrow",
    summary: "Release blocked because whole-second ledger timestamp reached or passed deadline_s.",
  },
  1018: {
    code: 1018,
    name: "InvalidPolicyParams",
    category: "Mandate Policy",
    summary: "Policy bounds invalid (require 0 < per_call <= window <= lifetime and 1..32 merchants).",
  },
  1019: {
    code: 1019,
    name: "PqKeyNotConfigured",
    category: "CAP-87 PQ Crypto",
    summary: "No 1,952-byte FIPS 204 ML-DSA-65 root public key is stored on this vault.",
  },
  1020: {
    code: 1020,
    name: "InvalidDepositTarget",
    category: "CAP-84 Muxed",
    summary: "CAP-84 W... MuxedAddress base contract does not match this vault.",
  },
  1021: {
    code: 1021,
    name: "InvalidPqContext",
    category: "CAP-87 PQ Crypto",
    summary: "CAP-87 ML-DSA-65 domain context exceeds 255 bytes.",
  },
  1022: {
    code: 1022,
    name: "QuoteTtlTooLong",
    category: "Replay & Time",
    summary: "Quote expires_at_s exceeds MAX_QUOTE_TTL_S (3,600s).",
  },
  1023: {
    code: 1023,
    name: "Unauthorized",
    category: "Authorization",
    summary: "Caller lacks required owner, agent, or merchant authorization.",
  },
  1024: {
    code: 1024,
    name: "DuplicateAttestation",
    category: "CAP-84 Muxed",
    summary: "This (tx_hash, event_index) CAP-84 deposit attestation was already credited.",
  },
  1025: {
    code: 1025,
    name: "InsufficientSurplus",
    category: "CAP-84 Muxed",
    summary: "Unattributed XLM SAC surplus cannot cover the requested attestation credit.",
  },
  1026: {
    code: 1026,
    name: "ArithmeticOverflow",
    category: "Vault State",
    summary: "Checked stroop or timestamp arithmetic overflowed safe bounds.",
  },
  1027: {
    code: 1027,
    name: "NotInitialized",
    category: "Vault State",
    summary: "Vault has not been initialized yet on this contract instance.",
  },
};

export function decodeSorobanError(rawInput: unknown): DecodedContractError {
  const raw =
    typeof rawInput === "string"
      ? rawInput
      : rawInput instanceof Error
        ? rawInput.message
        : String(rawInput ?? "Unknown Soroban error");

  // Match Error(Contract, #1009) or ContractError(1009)
  const contractCodeMatch = raw.match(/(?:Error\(Contract,\s*#|ContractError\(|OgError\()(\d{4})/i);
  if (contractCodeMatch) {
    const code = Number(contractCodeMatch[1]);
    const spec = OG_ERROR_CATALOG[code];
    if (spec) {
      return {
        code: spec.code,
        name: spec.name,
        category: spec.category,
        summary: spec.summary,
        raw,
      };
    }
    return {
      code,
      name: `ContractError_${code}`,
      category: "Soroban Host",
      summary: `Contract aborted with custom error code #${code}.`,
      raw,
    };
  }

  // CAP-87 ML-DSA-65 invalid signature trap from Protocol 30 host
  if (/Error\(Crypto,\s*InvalidInput\)/i.test(raw) || /ml_dsa_65/i.test(raw)) {
    return {
      code: null,
      name: "CryptoInvalidInput",
      category: "CAP-87 PQ Crypto",
      summary: "CAP-87 host ml_dsa_65_verify rejected the signature (bit flip, wrong key, or stale rotation_nonce).",
      raw,
    };
  }

  if (/Error\(Auth,\s*InvalidAction\)/i.test(raw) || /InvalidAction/i.test(raw)) {
    return {
      code: null,
      name: "AuthInvalidAction",
      category: "Authorization",
      summary: "Soroban authorization entry failed verification or argument-scoped auth did not match.",
      raw,
    };
  }

  if (/Error\(Storage,\s*MissingValue\)/i.test(raw)) {
    return {
      code: null,
      name: "StorageMissingValue",
      category: "Vault State",
      summary: "Requested contract storage entry does not exist or its TTL expired.",
      raw,
    };
  }

  if (/Error\(Budget,\s*ExceededLimit\)/i.test(raw)) {
    return {
      code: null,
      name: "BudgetExceededLimit",
      category: "Soroban Host",
      summary: "Transaction simulation exceeded Soroban Protocol 30 CPU or memory limits.",
      raw,
    };
  }

  return {
    code: null,
    name: "RpcOrHostError",
    category: "Soroban Host",
    summary: raw.length > 180 ? `${raw.slice(0, 177)}...` : raw,
    raw,
  };
}
