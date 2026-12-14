#![no_std]

pub mod errors;
pub mod events;
pub mod storage;
pub mod types;

#[cfg(test)]
mod test;

use soroban_sdk::{
    contract, contractimpl, token::TokenClient, xdr::ToXdr, Address, Bytes, BytesN, Env,
    MuxedAddress, Vec,
};

use crate::errors::OgError;
use crate::events::{
    OgDepositEvent, OgEscrowEvent, OgInitEvent, OgMandateEvent, OgOwnerRotatedEvent, OgRevokeEvent,
    OgSettleEvent, OgVaultPausedEvent, OgWithdrawEvent,
};
use crate::storage::{
    has_config, is_attested, is_nonce_used, mark_attested, mark_nonce_used, read_config,
    read_escrow, read_mandate, read_pq_root_key, read_receipt, read_tenant_balance,
    touch_pq_root_key, write_config, write_escrow, write_mandate, write_pq_root_key, write_receipt,
    write_tenant_balance,
};
use crate::types::{
    OgConservationSnapshot, OgEscrow, OgEscrowStatus, OgMandate, OgQuote, OgSettlementReceipt,
    OgVaultConfig,
};

/// Maximum allowed quote or PQ authorization lifetime (1 hour, whole seconds).
pub const MAX_QUOTE_TTL_S: u64 = 3_600;

/// Maximum merchant allowlist entries per agent mandate to bound footprint size.
pub const MAX_ALLOWED_MERCHANTS: u32 = 32;

/// Canonical domain separators for quote hashes and FIPS 204 ML-DSA-65 verification.
pub const QUOTE_DOMAIN_TAG: &[u8] = b"OG_X402_QUOTE_V1";
pub const PQ_ROTATE_DOMAIN_TAG: &[u8] = b"OG_PQ_ROTATE_V1";
pub const PQ_MANDATE_DOMAIN_TAG: &[u8] = b"OG_PQ_MANDATE_V1";

/// Hardcoded FIPS 204 ML-DSA-65 context strings (strictly <= 255 bytes).
pub const PQ_CONTEXT_ROTATE: &[u8] = b"ORBITGATE_P30_MLDSA65_ROTATE_V1";
pub const PQ_CONTEXT_MANDATE: &[u8] = b"ORBITGATE_P30_MLDSA65_MANDATE_V1";

fn add_i128(a: i128, b: i128) -> Result<i128, OgError> {
    a.checked_add(b).ok_or(OgError::ArithmeticOverflow)
}

fn sub_i128(a: i128, b: i128) -> Result<i128, OgError> {
    a.checked_sub(b).ok_or(OgError::ArithmeticOverflow)
}

fn add_u64(a: u64, b: u64) -> Result<u64, OgError> {
    a.checked_add(b).ok_or(OgError::ArithmeticOverflow)
}

fn validate_whole_sec_expiry(now_s: u64, expires_at_s: u64) -> Result<(), OgError> {
    if now_s > expires_at_s {
        return Err(OgError::QuoteExpired);
    }
    let max_expiry = add_u64(now_s, MAX_QUOTE_TTL_S)?;
    if expires_at_s > max_expiry {
        return Err(OgError::QuoteTtlTooLong);
    }
    Ok(())
}

fn hash_merchants(env: &Env, allowed_merchants: &Vec<Address>) -> BytesN<32> {
    let mut buf = Bytes::new(env);
    buf.extend_from_slice(&allowed_merchants.len().to_be_bytes());
    for merchant in allowed_merchants.iter() {
        buf.append(&merchant.to_xdr(env));
    }
    env.crypto().sha256(&buf).into()
}

fn build_quote_hash(
    env: &Env,
    agent: &Address,
    merchant: &Address,
    amount: i128,
    nonce: u64,
    expires_at_s: u64,
    resource_uri_hash: &BytesN<32>,
) -> BytesN<32> {
    let mut buf = Bytes::from_slice(env, QUOTE_DOMAIN_TAG);
    let net_id: BytesN<32> = env.ledger().network_id();
    buf.extend_from_slice(&net_id.to_array());
    buf.append(&env.current_contract_address().to_xdr(env));
    buf.append(&agent.to_xdr(env));
    buf.append(&merchant.to_xdr(env));
    buf.extend_from_slice(&amount.to_be_bytes());
    buf.extend_from_slice(&nonce.to_be_bytes());
    buf.extend_from_slice(&expires_at_s.to_be_bytes());
    buf.extend_from_slice(&resource_uri_hash.to_array());
    env.crypto().sha256(&buf).into()
}

fn build_pq_rotate_payload(
    env: &Env,
    new_owner: &Address,
    rotation_nonce: u64,
    expires_at_s: u64,
) -> Bytes {
    let mut buf = Bytes::from_slice(env, PQ_ROTATE_DOMAIN_TAG);
    let net_id: BytesN<32> = env.ledger().network_id();
    buf.extend_from_slice(&net_id.to_array());
    buf.append(&env.current_contract_address().to_xdr(env));
    buf.append(&new_owner.to_xdr(env));
    buf.extend_from_slice(&rotation_nonce.to_be_bytes());
    buf.extend_from_slice(&expires_at_s.to_be_bytes());
    buf
}

#[allow(clippy::too_many_arguments)]
fn build_pq_mandate_payload(
    env: &Env,
    agent: &Address,
    tenant_id: u64,
    per_call_cap: i128,
    window_cap: i128,
    window_s: u64,
    lifetime_cap: i128,
    allowed_merchants: &Vec<Address>,
    escrow_dispute_s: u64,
    pq_mandate_nonce: u64,
    expires_at_s: u64,
) -> Bytes {
    let mut buf = Bytes::from_slice(env, PQ_MANDATE_DOMAIN_TAG);
    let net_id: BytesN<32> = env.ledger().network_id();
    buf.extend_from_slice(&net_id.to_array());
    buf.append(&env.current_contract_address().to_xdr(env));
    buf.append(&agent.to_xdr(env));
    buf.extend_from_slice(&tenant_id.to_be_bytes());
    buf.extend_from_slice(&per_call_cap.to_be_bytes());
    buf.extend_from_slice(&window_cap.to_be_bytes());
    buf.extend_from_slice(&window_s.to_be_bytes());
    buf.extend_from_slice(&lifetime_cap.to_be_bytes());
    buf.extend_from_slice(&escrow_dispute_s.to_be_bytes());
    let merchants_digest = hash_merchants(env, allowed_merchants);
    buf.extend_from_slice(&merchants_digest.to_array());
    buf.extend_from_slice(&pq_mandate_nonce.to_be_bytes());
    buf.extend_from_slice(&expires_at_s.to_be_bytes());
    buf
}

#[allow(clippy::too_many_arguments)]
fn apply_mandate_update(
    env: &Env,
    agent: Address,
    tenant_id: u64,
    per_call_cap: i128,
    window_cap: i128,
    window_s: u64,
    lifetime_cap: i128,
    allowed_merchants: Vec<Address>,
    escrow_dispute_s: u64,
    pq_authorized: bool,
) -> Result<(), OgError> {
    if per_call_cap <= 0
        || window_cap < per_call_cap
        || lifetime_cap < window_cap
        || window_s == 0
        || escrow_dispute_s > MAX_QUOTE_TTL_S
        || allowed_merchants.is_empty()
        || allowed_merchants.len() > MAX_ALLOWED_MERCHANTS
    {
        return Err(OgError::InvalidPolicyParams);
    }

    let now_s = env.ledger().timestamp();
    let (window_spent, window_start_s, lifetime_spent) = match read_mandate(env, &agent) {
        Some(existing) => (
            existing.window_spent,
            existing.window_start_s,
            existing.lifetime_spent,
        ),
        None => (0_i128, now_s, 0_i128),
    };

    let mandate = OgMandate {
        agent: agent.clone(),
        tenant_id,
        per_call_cap,
        window_cap,
        window_s,
        lifetime_cap,
        window_spent,
        window_start_s,
        lifetime_spent,
        allowed_merchants,
        escrow_dispute_s,
        active: true,
    };
    write_mandate(env, &mandate);

    OgMandateEvent {
        agent,
        tenant_id,
        per_call_cap,
        window_cap,
        lifetime_cap,
        active: true,
        pq_authorized,
    }
    .publish(env);

    Ok(())
}

fn validate_and_debit_quote(
    env: &Env,
    config: &mut OgVaultConfig,
    agent: &Address,
    quote: &OgQuote,
    is_escrow: bool,
) -> Result<(u64, u64, u64), OgError> {
    if config.paused {
        return Err(OgError::VaultPaused);
    }
    if quote.amount <= 0 {
        return Err(OgError::InvalidAmount);
    }
    if is_nonce_used(env, agent, quote.nonce) {
        return Err(OgError::NonceReplayed);
    }

    // CAP-88 whole-second timestamp validation: dt == 0 safe, never divides by dt.
    let now_s = env.ledger().timestamp();
    validate_whole_sec_expiry(now_s, quote.expires_at_s)?;

    let expected_hash = build_quote_hash(
        env,
        agent,
        &quote.merchant,
        quote.amount,
        quote.nonce,
        quote.expires_at_s,
        &quote.resource_uri_hash,
    );
    if expected_hash != quote.quote_hash {
        return Err(OgError::QuoteHashMismatch);
    }

    let mut mandate = read_mandate(env, agent).ok_or(OgError::MandateNotFound)?;
    if !mandate.active {
        return Err(OgError::MandateRevoked);
    }
    if is_escrow && mandate.escrow_dispute_s == 0 {
        return Err(OgError::InvalidPolicyParams);
    }

    let mut merchant_allowed = false;
    for allowed in mandate.allowed_merchants.iter() {
        if allowed == quote.merchant {
            merchant_allowed = true;
            break;
        }
    }
    if !merchant_allowed {
        return Err(OgError::MerchantNotAllowed);
    }

    if quote.amount > mandate.per_call_cap {
        return Err(OgError::PerCallCapExceeded);
    }

    // CAP-88 safe rolling window: consecutive ledgers with identical now_s accumulate cleanly.
    if now_s.saturating_sub(mandate.window_start_s) >= mandate.window_s {
        mandate.window_start_s = now_s;
        mandate.window_spent = 0;
    }

    let next_window_spent = add_i128(mandate.window_spent, quote.amount)?;
    if next_window_spent > mandate.window_cap {
        return Err(OgError::WindowCapExceeded);
    }

    let next_lifetime_spent = add_i128(mandate.lifetime_spent, quote.amount)?;
    if next_lifetime_spent > mandate.lifetime_cap {
        return Err(OgError::LifetimeCapExceeded);
    }

    let tenant_bal = read_tenant_balance(env, mandate.tenant_id);
    if tenant_bal < quote.amount {
        return Err(OgError::InsufficientTenantBalance);
    }

    let next_tenant_bal = sub_i128(tenant_bal, quote.amount)?;
    let next_total_tenant = sub_i128(config.total_tenant_balance, quote.amount)?;
    let next_target_total = if is_escrow {
        add_i128(config.total_escrowed, quote.amount)?
    } else {
        add_i128(config.total_settled, quote.amount)?
    };

    // Strict Checks-Effects-Interactions: commit nonce, mandate, tenant balance, and config first.
    mark_nonce_used(env, agent, quote.nonce);
    mandate.window_spent = next_window_spent;
    mandate.lifetime_spent = next_lifetime_spent;
    let tenant_id = mandate.tenant_id;
    let dispute_s = mandate.escrow_dispute_s;
    write_mandate(env, &mandate);
    write_tenant_balance(env, tenant_id, next_tenant_bal);

    config.total_tenant_balance = next_total_tenant;
    if is_escrow {
        config.total_escrowed = next_target_total;
    } else {
        config.total_settled = next_target_total;
    }
    write_config(env, config);

    Ok((tenant_id, now_s, dispute_s))
}

#[contract]
pub struct OrbitGateVault;

#[contractimpl]
impl OrbitGateVault {
    /// Initialize vault configuration in Instance storage and optional FIPS 204
    /// ML-DSA-65 root public key (1,952 bytes) in Persistent storage.
    pub fn init(
        env: Env,
        owner: Address,
        token: Address,
        pq_root_pubkey: Option<BytesN<1952>>,
    ) -> Result<(), OgError> {
        if has_config(&env) {
            return Err(OgError::AlreadyInitialized);
        }
        owner.require_auth();

        let pq_key_configured = pq_root_pubkey.is_some();
        if let Some(pk) = pq_root_pubkey {
            write_pq_root_key(&env, &pk);
        }

        let cfg = OgVaultConfig {
            owner: owner.clone(),
            token: token.clone(),
            paused: false,
            rotation_nonce: 0,
            pq_mandate_nonce: 0,
            pq_key_configured,
            total_deposited: 0,
            total_tenant_balance: 0,
            total_escrowed: 0,
            total_settled: 0,
            total_withdrawn: 0,
            total_refunded: 0,
        };
        write_config(&env, &cfg);

        OgInitEvent {
            owner,
            token,
            pq_key_configured,
        }
        .publish(&env);

        Ok(())
    }

    /// Pause or unpause spending and deposits. Owner-only.
    pub fn set_paused(env: Env, paused: bool) -> Result<(), OgError> {
        let mut cfg = read_config(&env)?;
        cfg.owner.require_auth();
        cfg.paused = paused;
        write_config(&env, &cfg);

        OgVaultPausedEvent {
            owner: cfg.owner,
            paused,
        }
        .publish(&env);

        Ok(())
    }

    /// CAP-84 active muxed deposit. Decomposes `MuxedAddress` via `.address()`
    /// before verifying the target is this vault, never stores `MuxedAddress`
    /// in any `DataKey`, and credits `TenantBal(to_muxed.id().unwrap_or(0))`.
    pub fn deposit(
        env: Env,
        from: Address,
        to_muxed: MuxedAddress,
        amount: i128,
    ) -> Result<i128, OgError> {
        let mut cfg = read_config(&env)?;
        if cfg.paused {
            return Err(OgError::VaultPaused);
        }
        if amount <= 0 {
            return Err(OgError::InvalidAmount);
        }

        // Decompose MuxedAddress first and require exact contract address match.
        if to_muxed.address() != env.current_contract_address() {
            return Err(OgError::InvalidDepositTarget);
        }
        from.require_auth();

        let tenant_id = to_muxed.id().unwrap_or(0);
        let cur_bal = read_tenant_balance(&env, tenant_id);
        let next_bal = add_i128(cur_bal, amount)?;
        cfg.total_tenant_balance = add_i128(cfg.total_tenant_balance, amount)?;
        cfg.total_deposited = add_i128(cfg.total_deposited, amount)?;

        // Commit accounting state prior to external token transfer (CEI).
        write_tenant_balance(&env, tenant_id, next_bal);
        write_config(&env, &cfg);

        TokenClient::new(&env, &cfg.token).transfer(&from, &to_muxed, &amount);

        OgDepositEvent {
            tenant_id,
            from,
            amount,
            attested: false,
        }
        .publish(&env);

        Ok(next_bal)
    }

    /// CAP-84 passive muxed deposit attestation for direct `W...` SAC transfers.
    /// Deduplicates `(tx_id, ev_idx)` in Persistent storage and enforces
    /// `amount <= unattributed_surplus` against live `SAC.balance(&contract_id)`.
    pub fn attest_muxed_deposit(
        env: Env,
        tx_id: BytesN<32>,
        ev_idx: u32,
        to_muxed: MuxedAddress,
        amount: i128,
    ) -> Result<i128, OgError> {
        let mut cfg = read_config(&env)?;
        cfg.owner.require_auth();
        if cfg.paused {
            return Err(OgError::VaultPaused);
        }
        if amount <= 0 {
            return Err(OgError::InvalidAmount);
        }
        if to_muxed.address() != env.current_contract_address() {
            return Err(OgError::InvalidDepositTarget);
        }
        if is_attested(&env, &tx_id, ev_idx) {
            return Err(OgError::DuplicateAttestation);
        }

        let sac_bal = TokenClient::new(&env, &cfg.token).balance(&env.current_contract_address());
        let liabilities = add_i128(cfg.total_tenant_balance, cfg.total_escrowed)?;
        let unattributed_surplus = sac_bal.checked_sub(liabilities).unwrap_or(0);
        if amount > unattributed_surplus {
            return Err(OgError::InsufficientSurplus);
        }

        let tenant_id = to_muxed.id().unwrap_or(0);
        let cur_bal = read_tenant_balance(&env, tenant_id);
        let next_bal = add_i128(cur_bal, amount)?;
        cfg.total_tenant_balance = add_i128(cfg.total_tenant_balance, amount)?;
        cfg.total_deposited = add_i128(cfg.total_deposited, amount)?;

        mark_attested(&env, &tx_id, ev_idx);
        write_tenant_balance(&env, tenant_id, next_bal);
        write_config(&env, &cfg);

        OgDepositEvent {
            tenant_id,
            from: cfg.owner,
            amount,
            attested: true,
        }
        .publish(&env);

        Ok(next_bal)
    }

    /// Create or update an agent spending mandate while preserving active
    /// `window_spent`, `window_start_s`, and `lifetime_spent` accumulators.
    #[allow(clippy::too_many_arguments)]
    pub fn upsert_mandate(
        env: Env,
        agent: Address,
        tenant_id: u64,
        per_call_cap: i128,
        window_cap: i128,
        window_s: u64,
        lifetime_cap: i128,
        allowed_merchants: Vec<Address>,
        escrow_dispute_s: u64,
    ) -> Result<(), OgError> {
        let cfg = read_config(&env)?;
        cfg.owner.require_auth();

        apply_mandate_update(
            &env,
            agent,
            tenant_id,
            per_call_cap,
            window_cap,
            window_s,
            lifetime_cap,
            allowed_merchants,
            escrow_dispute_s,
            false,
        )
    }

    /// CAP-87 post-quantum FIPS 204 ML-DSA-65 mandate authorization.
    /// Loads the pinned 1,952-byte verifying key from Persistent storage,
    /// enforces hardcoded domain context (`<= 255 B`), reconstructs the
    /// canonical payload with monotonic `pq_mandate_nonce` and whole-second
    /// expiry, and verifies via Protocol 30 `ml_dsa_65_verify`.
    #[allow(clippy::too_many_arguments)]
    pub fn authorize_mandate_pq(
        env: Env,
        agent: Address,
        tenant_id: u64,
        per_call_cap: i128,
        window_cap: i128,
        window_s: u64,
        lifetime_cap: i128,
        allowed_merchants: Vec<Address>,
        escrow_dispute_s: u64,
        expires_at_s: u64,
        ml_dsa_sig: BytesN<3309>,
    ) -> Result<(), OgError> {
        let mut cfg = read_config(&env)?;
        let pq_pk = read_pq_root_key(&env).ok_or(OgError::PqKeyNotConfigured)?;
        let now_s = env.ledger().timestamp();
        validate_whole_sec_expiry(now_s, expires_at_s)?;

        let payload = build_pq_mandate_payload(
            &env,
            &agent,
            tenant_id,
            per_call_cap,
            window_cap,
            window_s,
            lifetime_cap,
            &allowed_merchants,
            escrow_dispute_s,
            cfg.pq_mandate_nonce,
            expires_at_s,
        );
        let ctx = Bytes::from_slice(&env, PQ_CONTEXT_MANDATE);
        env.crypto()
            .ml_dsa_65_verify(&pq_pk, &payload, &ml_dsa_sig, &ctx);

        cfg.pq_mandate_nonce = add_u64(cfg.pq_mandate_nonce, 1)?;
        write_config(&env, &cfg);
        touch_pq_root_key(&env);

        apply_mandate_update(
            &env,
            agent,
            tenant_id,
            per_call_cap,
            window_cap,
            window_s,
            lifetime_cap,
            allowed_merchants,
            escrow_dispute_s,
            true,
        )
    }

    /// Immediately disable an agent mandate. Owner-only.
    pub fn revoke_mandate(env: Env, agent: Address) -> Result<(), OgError> {
        let cfg = read_config(&env)?;
        cfg.owner.require_auth();

        let mut mandate = read_mandate(&env, &agent).ok_or(OgError::MandateNotFound)?;
        mandate.active = false;
        write_mandate(&env, &mandate);

        OgRevokeEvent {
            agent,
            actor: cfg.owner,
        }
        .publish(&env);

        Ok(())
    }

    /// CAP-87 post-quantum owner rotation verified via Protocol 30 `ml_dsa_65_verify`.
    /// Note: outer Stellar transaction envelopes remain Ed25519; ML-DSA-65 protects
    /// vault-level authority recovery with monotonic `rotation_nonce` and whole-second expiry.
    pub fn rotate_owner_pq(
        env: Env,
        new_owner: Address,
        expires_at_s: u64,
        ml_dsa_sig: BytesN<3309>,
    ) -> Result<(), OgError> {
        let mut cfg = read_config(&env)?;
        let pq_pk = read_pq_root_key(&env).ok_or(OgError::PqKeyNotConfigured)?;
        let now_s = env.ledger().timestamp();
        validate_whole_sec_expiry(now_s, expires_at_s)?;

        let payload = build_pq_rotate_payload(&env, &new_owner, cfg.rotation_nonce, expires_at_s);
        let ctx = Bytes::from_slice(&env, PQ_CONTEXT_ROTATE);
        env.crypto()
            .ml_dsa_65_verify(&pq_pk, &payload, &ml_dsa_sig, &ctx);

        new_owner.require_auth();

        let old_owner = cfg.owner;
        cfg.owner = new_owner.clone();
        cfg.rotation_nonce = add_u64(cfg.rotation_nonce, 1)?;
        write_config(&env, &cfg);
        touch_pq_root_key(&env);

        OgOwnerRotatedEvent {
            old_owner,
            new_owner,
            rotation_nonce: cfg.rotation_nonce,
        }
        .publish(&env);

        Ok(())
    }

    /// Direct x402 settlement governed by on-chain mandate caps and allowlist.
    /// Strict CEI: nonce, caps, tenant balance, config, and receipt are written
    /// before transferring SAC funds to `quote.merchant`.
    pub fn settle_x402(
        env: Env,
        agent: Address,
        quote: OgQuote,
    ) -> Result<OgSettlementReceipt, OgError> {
        agent.require_auth();

        let mut cfg = read_config(&env)?;
        let (tenant_id, now_s, _) =
            validate_and_debit_quote(&env, &mut cfg, &agent, &quote, false)?;

        let receipt = OgSettlementReceipt {
            quote_hash: quote.quote_hash.clone(),
            tenant_id,
            agent: agent.clone(),
            merchant: quote.merchant.clone(),
            amount: quote.amount,
            settled_at_s: now_s,
            via_escrow: false,
        };
        write_receipt(&env, &receipt);

        let merchant_muxed: MuxedAddress = (&quote.merchant).into();
        TokenClient::new(&env, &cfg.token).transfer(
            &env.current_contract_address(),
            &merchant_muxed,
            &quote.amount,
        );

        OgSettleEvent {
            agent,
            merchant: quote.merchant,
            quote_hash: quote.quote_hash,
            tenant_id,
            amount: quote.amount,
            nonce: quote.nonce,
        }
        .publish(&env);

        Ok(receipt)
    }

    /// Open a single-shot x402 escrow locking `quote.amount` until whole-second
    /// deadline `D = now_s + escrow_dispute_s`.
    /// Strict CAP-88 partition: `release_escrow` requires `timestamp < D`,
    /// `refund_escrow` requires `timestamp >= D`.
    pub fn open_escrow_x402(env: Env, agent: Address, quote: OgQuote) -> Result<OgEscrow, OgError> {
        agent.require_auth();

        if read_escrow(&env, &quote.quote_hash).is_some() {
            return Err(OgError::EscrowNotOpen);
        }

        let mut cfg = read_config(&env)?;
        let (tenant_id, now_s, dispute_s) =
            validate_and_debit_quote(&env, &mut cfg, &agent, &quote, true)?;
        let deadline_s = add_u64(now_s, dispute_s)?;

        let escrow = OgEscrow {
            quote_hash: quote.quote_hash.clone(),
            tenant_id,
            agent: agent.clone(),
            merchant: quote.merchant.clone(),
            amount: quote.amount,
            opened_at_s: now_s,
            deadline_s,
            status: OgEscrowStatus::Open,
        };
        write_escrow(&env, &escrow);

        OgEscrowEvent {
            quote_hash: quote.quote_hash,
            tenant_id,
            agent,
            merchant: quote.merchant,
            amount: quote.amount,
            status: OgEscrowStatus::Open,
            reason_code: 0,
        }
        .publish(&env);

        Ok(escrow)
    }

    /// Single-shot escrow release to merchant strictly before deadline (`now_s < D`).
    /// Authorized by either the escrow's `agent` or the vault `owner`.
    pub fn release_escrow(
        env: Env,
        caller: Address,
        quote_hash: BytesN<32>,
    ) -> Result<OgSettlementReceipt, OgError> {
        let mut cfg = read_config(&env)?;
        let mut escrow = read_escrow(&env, &quote_hash).ok_or(OgError::EscrowNotFound)?;
        if escrow.status != OgEscrowStatus::Open {
            return Err(OgError::EscrowNotOpen);
        }
        if caller != escrow.agent && caller != cfg.owner {
            return Err(OgError::Unauthorized);
        }
        caller.require_auth();

        // CAP-88 strict partition: release valid strictly when timestamp < deadline_s.
        let now_s = env.ledger().timestamp();
        if now_s >= escrow.deadline_s {
            return Err(OgError::DisputeWindowClosed);
        }

        escrow.status = OgEscrowStatus::Released;
        cfg.total_escrowed = sub_i128(cfg.total_escrowed, escrow.amount)?;
        cfg.total_settled = add_i128(cfg.total_settled, escrow.amount)?;

        let receipt = OgSettlementReceipt {
            quote_hash: escrow.quote_hash.clone(),
            tenant_id: escrow.tenant_id,
            agent: escrow.agent.clone(),
            merchant: escrow.merchant.clone(),
            amount: escrow.amount,
            settled_at_s: now_s,
            via_escrow: true,
        };

        // Strict CEI: commit status, config totals, and receipt before SAC transfer.
        write_escrow(&env, &escrow);
        write_config(&env, &cfg);
        write_receipt(&env, &receipt);

        let merchant_muxed: MuxedAddress = (&escrow.merchant).into();
        TokenClient::new(&env, &cfg.token).transfer(
            &env.current_contract_address(),
            &merchant_muxed,
            &escrow.amount,
        );

        OgEscrowEvent {
            quote_hash: escrow.quote_hash,
            tenant_id: escrow.tenant_id,
            agent: escrow.agent,
            merchant: escrow.merchant,
            amount: escrow.amount,
            status: OgEscrowStatus::Released,
            reason_code: 0,
        }
        .publish(&env);

        Ok(receipt)
    }

    /// Single-shot escrow refund back to tenant balance strictly at or after
    /// deadline (`now_s >= D`). Zero external token calls; preserves conservative
    /// mandate spend counters so callers cannot cycle escrows to bypass rate limits.
    pub fn refund_escrow(
        env: Env,
        quote_hash: BytesN<32>,
        reason_code: u32,
    ) -> Result<i128, OgError> {
        let mut cfg = read_config(&env)?;
        let mut escrow = read_escrow(&env, &quote_hash).ok_or(OgError::EscrowNotFound)?;
        if escrow.status != OgEscrowStatus::Open {
            return Err(OgError::EscrowNotOpen);
        }

        // CAP-88 strict partition: refund valid strictly when timestamp >= deadline_s.
        let now_s = env.ledger().timestamp();
        if now_s < escrow.deadline_s {
            return Err(OgError::DisputeWindowActive);
        }

        let cur_bal = read_tenant_balance(&env, escrow.tenant_id);
        let next_bal = add_i128(cur_bal, escrow.amount)?;
        cfg.total_escrowed = sub_i128(cfg.total_escrowed, escrow.amount)?;
        cfg.total_tenant_balance = add_i128(cfg.total_tenant_balance, escrow.amount)?;
        cfg.total_refunded = add_i128(cfg.total_refunded, escrow.amount)?;
        escrow.status = OgEscrowStatus::Refunded;

        write_escrow(&env, &escrow);
        write_tenant_balance(&env, escrow.tenant_id, next_bal);
        write_config(&env, &cfg);

        OgEscrowEvent {
            quote_hash: escrow.quote_hash,
            tenant_id: escrow.tenant_id,
            agent: escrow.agent,
            merchant: escrow.merchant,
            amount: escrow.amount,
            status: OgEscrowStatus::Refunded,
            reason_code,
        }
        .publish(&env);

        Ok(next_bal)
    }

    /// Withdraw unencumbered tenant funds to `to`. Owner-only (remains available
    /// even when paused for emergency treasury recovery).
    pub fn withdraw_unused(
        env: Env,
        to: Address,
        tenant_id: u64,
        amount: i128,
    ) -> Result<i128, OgError> {
        let mut cfg = read_config(&env)?;
        cfg.owner.require_auth();
        if amount <= 0 {
            return Err(OgError::InvalidAmount);
        }

        let cur_bal = read_tenant_balance(&env, tenant_id);
        if cur_bal < amount {
            return Err(OgError::InsufficientTenantBalance);
        }
        let next_bal = sub_i128(cur_bal, amount)?;
        cfg.total_tenant_balance = sub_i128(cfg.total_tenant_balance, amount)?;
        cfg.total_withdrawn = add_i128(cfg.total_withdrawn, amount)?;

        // Strict CEI before external SAC transfer.
        write_tenant_balance(&env, tenant_id, next_bal);
        write_config(&env, &cfg);

        let to_muxed: MuxedAddress = (&to).into();
        TokenClient::new(&env, &cfg.token).transfer(
            &env.current_contract_address(),
            &to_muxed,
            &amount,
        );

        OgWithdrawEvent {
            tenant_id,
            to,
            amount,
        }
        .publish(&env);

        Ok(next_bal)
    }

    // ---- Read-only views and deterministic payload helpers ----

    pub fn get_config(env: Env) -> Result<OgVaultConfig, OgError> {
        read_config(&env)
    }

    pub fn get_pq_pubkey(env: Env) -> Option<BytesN<1952>> {
        read_pq_root_key(&env)
    }

    pub fn get_mandate(env: Env, agent: Address) -> Option<OgMandate> {
        read_mandate(&env, &agent)
    }

    pub fn get_tenant_balance(env: Env, tenant_id: u64) -> i128 {
        read_tenant_balance(&env, tenant_id)
    }

    pub fn get_escrow(env: Env, quote_hash: BytesN<32>) -> Option<OgEscrow> {
        read_escrow(&env, &quote_hash)
    }

    pub fn get_receipt(env: Env, quote_hash: BytesN<32>) -> Option<OgSettlementReceipt> {
        read_receipt(&env, &quote_hash)
    }

    pub fn get_conservation(env: Env) -> Result<OgConservationSnapshot, OgError> {
        let cfg = read_config(&env)?;
        let sac_balance =
            TokenClient::new(&env, &cfg.token).balance(&env.current_contract_address());
        let tracked_liabilities = add_i128(cfg.total_tenant_balance, cfg.total_escrowed)?;
        let accounted_total = add_i128(
            add_i128(tracked_liabilities, cfg.total_settled)?,
            cfg.total_withdrawn,
        )?;
        let unattributed_surplus = sac_balance.checked_sub(tracked_liabilities).unwrap_or(0);

        Ok(OgConservationSnapshot {
            sac_balance,
            tracked_liabilities,
            unattributed_surplus,
            accounting_balanced: cfg.total_deposited == accounted_total,
            solvent: sac_balance >= tracked_liabilities,
        })
    }

    pub fn compute_quote_hash(
        env: Env,
        agent: Address,
        merchant: Address,
        amount: i128,
        nonce: u64,
        expires_at_s: u64,
        resource_uri_hash: BytesN<32>,
    ) -> BytesN<32> {
        build_quote_hash(
            &env,
            &agent,
            &merchant,
            amount,
            nonce,
            expires_at_s,
            &resource_uri_hash,
        )
    }

    pub fn compute_pq_rotate_payload(
        env: Env,
        new_owner: Address,
        rotation_nonce: u64,
        expires_at_s: u64,
    ) -> Bytes {
        build_pq_rotate_payload(&env, &new_owner, rotation_nonce, expires_at_s)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn compute_pq_mandate_payload(
        env: Env,
        agent: Address,
        tenant_id: u64,
        per_call_cap: i128,
        window_cap: i128,
        window_s: u64,
        lifetime_cap: i128,
        allowed_merchants: Vec<Address>,
        escrow_dispute_s: u64,
        pq_mandate_nonce: u64,
        expires_at_s: u64,
    ) -> Bytes {
        build_pq_mandate_payload(
            &env,
            &agent,
            tenant_id,
            per_call_cap,
            window_cap,
            window_s,
            lifetime_cap,
            &allowed_merchants,
            escrow_dispute_s,
            pq_mandate_nonce,
            expires_at_s,
        )
    }
}
