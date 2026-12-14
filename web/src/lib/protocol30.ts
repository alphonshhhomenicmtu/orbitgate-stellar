import { Address, StrKey, xdr } from "@stellar/stellar-sdk";

export const MAX_U64 = 0xffff_ffff_ffff_ffffn;
export const QUOTE_DOMAIN_PREFIX = "OG_X402_QUOTE_V1";

export interface DecodedMuxedContract {
  contractId: string;
  tenantId: bigint;
}

export function encodeMuxedVaultAddress(contractId: string, tenantId: bigint): string {
  if (!StrKey.isValidContract(contractId)) {
    throw new Error(`Invalid C... contract ID for CAP-84 muxing: ${contractId}`);
  }
  if (tenantId < 0n || tenantId > MAX_U64) {
    throw new Error(`CAP-84 tenant_id must be a u64 (0..2^64-1), got ${tenantId.toString()}`);
  }
  const contractBytes = StrKey.decodeContract(contractId);
  const payload = new Uint8Array(40);
  payload.set(contractBytes, 0);
  const view = new DataView(payload.buffer, payload.byteOffset + 32, 8);
  view.setBigUint64(0, tenantId, false);
  return StrKey.encodeMuxedContract(payload);
}

export function decodeMuxedVaultAddress(muxedAddress: string): DecodedMuxedContract {
  if (!StrKey.isValidMuxedContract(muxedAddress)) {
    throw new Error(`Invalid W... CAP-84 muxed contract address: ${muxedAddress}`);
  }
  const raw = StrKey.decodeMuxedContract(muxedAddress);
  if (raw.length !== 40) {
    throw new Error(`Unexpected CAP-84 muxed payload length: ${raw.length} (expected 40)`);
  }
  const contractId = StrKey.encodeContract(raw.slice(0, 32));
  const view = new DataView(raw.buffer, raw.byteOffset + 32, 8);
  const tenantId = view.getBigUint64(0, false);
  return { contractId, tenantId };
}

export interface Cap88HeaderTiming {
  ledgerSeq: number;
  protocolVersion: number;
  closeTimeSec: bigint;
  closeTimeMs: bigint | null;
  subSecondMs: number | null;
  variant: string;
  div1000InvariantHolds: boolean | null;
}

export function extractCap88Timing(header: xdr.LedgerHeader): Cap88HeaderTiming {
  const closeTimeSec = header.scpValue.closeTime;
  const ext = header.scpValue.ext;

  let closeTimeMs: bigint | null = null;
  let variant: string = ext.type;

  if (ext.type === "stellarValueSignedMs") {
    closeTimeMs = ext.signedMsValue.closeTimeMs;
    variant = "STELLAR_VALUE_SIGNED_MS";
  } else if (ext.type === "stellarValueEmptyTxSetMs") {
    closeTimeMs = ext.proposedMsValue.closeTimeMs;
    variant = "STELLAR_VALUE_EMPTY_TX_SET_MS";
  }

  const subSecondMs = closeTimeMs !== null ? Number(closeTimeMs % 1000n) : null;
  const div1000InvariantHolds =
    closeTimeMs !== null ? closeTimeMs / 1000n === closeTimeSec : null;

  return {
    ledgerSeq: header.ledgerSeq,
    protocolVersion: header.ledgerVersion,
    closeTimeSec,
    closeTimeMs,
    subSecondMs,
    variant,
    div1000InvariantHolds,
  };
}

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function hexToBytes(hex: string): Uint8Array {
  const cleaned = hex.trim().replace(/^0x/i, "");
  if (cleaned.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(cleaned)) {
    throw new Error("Invalid hex string");
  }
  const out = new Uint8Array(cleaned.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(cleaned.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function encodeU64BigEndian(value: bigint): Uint8Array {
  if (value < 0n || value > MAX_U64) {
    throw new Error(`u64 out of range: ${value.toString()}`);
  }
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, value, false);
  return out;
}

export function encodeI128BigEndian(value: bigint): Uint8Array {
  const minI128 = -(1n << 127n);
  const maxI128 = (1n << 127n) - 1n;
  if (value < minI128 || value > maxI128) {
    throw new Error(`i128 out of range: ${value.toString()}`);
  }
  const unsigned = value < 0n ? (1n << 128n) + value : value;
  const out = new Uint8Array(16);
  const hi = unsigned >> 64n;
  const lo = unsigned & MAX_U64;
  const view = new DataView(out.buffer);
  view.setBigUint64(0, hi, false);
  view.setBigUint64(8, lo, false);
  return out;
}

export async function sha256Bytes(data: Uint8Array): Promise<Uint8Array> {
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", copy);
  return new Uint8Array(digest);
}

export async function sha256Utf8(text: string): Promise<Uint8Array> {
  return sha256Bytes(new TextEncoder().encode(text));
}

export interface CanonicalQuotePreimageInput {
  networkPassphrase: string;
  contractId: string;
  agentAddress: string;
  merchantAddress: string;
  amountStroops: bigint;
  nonce: bigint;
  expiresAtSec: bigint;
  resourceUri: string;
}

export interface ComputedQuotePayload {
  quoteHashBytes: Uint8Array;
  quoteHashHex: string;
  resourceUriHashBytes: Uint8Array;
  resourceUriHashHex: string;
}

export async function computeCanonicalQuoteHash(
  input: CanonicalQuotePreimageInput
): Promise<ComputedQuotePayload> {
  const domainBytes = new TextEncoder().encode(QUOTE_DOMAIN_PREFIX);
  const networkId = await sha256Utf8(input.networkPassphrase);
  const contractXdr = Address.fromString(input.contractId).toScVal().toXDR();
  const agentXdr = Address.fromString(input.agentAddress).toScVal().toXDR();
  const merchantXdr = Address.fromString(input.merchantAddress).toScVal().toXDR();
  const amountBe = encodeI128BigEndian(input.amountStroops);
  const nonceBe = encodeU64BigEndian(input.nonce);
  const expiresBe = encodeU64BigEndian(input.expiresAtSec);
  const resourceUriHashBytes = await sha256Utf8(input.resourceUri);

  const chunks = [
    domainBytes,
    networkId,
    new Uint8Array(contractXdr),
    new Uint8Array(agentXdr),
    new Uint8Array(merchantXdr),
    amountBe,
    nonceBe,
    expiresBe,
    resourceUriHashBytes,
  ];
  const totalLen = chunks.reduce((sum, c) => sum + c.byteLength, 0);
  const preimage = new Uint8Array(totalLen);
  let offset = 0;
  for (const chunk of chunks) {
    preimage.set(chunk, offset);
    offset += chunk.byteLength;
  }

  const quoteHashBytes = await sha256Bytes(preimage);
  return {
    quoteHashBytes,
    quoteHashHex: bytesToHex(quoteHashBytes),
    resourceUriHashBytes,
    resourceUriHashHex: bytesToHex(resourceUriHashBytes),
  };
}

export function truncateMiddle(value: string, head = 6, tail = 6): string {
  if (!value || value.length <= head + tail + 3) {
    return value;
  }
  return `${value.slice(0, head)}...${value.slice(-tail)}`;
}
