use soroban_sdk::{contracttype, Address, BytesN, Env};

use crate::errors::OgError;
use crate::types::{OgEscrow, OgMandate, OgSettlementReceipt, OgVaultConfig};

/// Nominal 5s ledger cadence TTL thresholds and extension horizons.
/// Every write extends BOTH instance storage (keeping WASM bytecode live)
/// and the mutated persistent entry.
pub const INSTANCE_TTL_THRESHOLD: u32 = 17_280;
pub const INSTANCE_TTL_BUMP: u32 = 518_400;

pub const PERSISTENT_LONG_THRESHOLD: u32 = 17_280;
pub const PERSISTENT_LONG_BUMP: u32 = 518_400;

pub const PERSISTENT_MED_THRESHOLD: u32 = 17_280;
pub const PERSISTENT_MED_BUMP: u32 = 120_960;

/// Storage keys. Never place `MuxedAddress` in any `OgDataKey` variant:
/// the Soroban host rejects `SC_ADDRESS_TYPE_MUXED_CONTRACT` keys.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum OgDataKey {
    Config,
    PqRootKey,
    Mandate(Address),
    TenantBal(u64),
    UsedNonce(Address, u64),
    Escrow(BytesN<32>),
    Receipt(BytesN<32>),
    AttestedTx(BytesN<32>, u32),
}

pub fn bump_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(INSTANCE_TTL_THRESHOLD, INSTANCE_TTL_BUMP);
}

fn bump_persistent_long(env: &Env, key: &OgDataKey) {
    env.storage()
        .persistent()
        .extend_ttl(key, PERSISTENT_LONG_THRESHOLD, PERSISTENT_LONG_BUMP);
}

fn bump_persistent_med(env: &Env, key: &OgDataKey) {
    env.storage()
        .persistent()
        .extend_ttl(key, PERSISTENT_MED_THRESHOLD, PERSISTENT_MED_BUMP);
}

pub fn has_config(env: &Env) -> bool {
    env.storage().instance().has(&OgDataKey::Config)
}

pub fn read_config(env: &Env) -> Result<OgVaultConfig, OgError> {
    env.storage()
        .instance()
        .get(&OgDataKey::Config)
        .ok_or(OgError::NotInitialized)
}

pub fn write_config(env: &Env, cfg: &OgVaultConfig) {
    env.storage().instance().set(&OgDataKey::Config, cfg);
    bump_instance(env);
}

pub fn read_pq_root_key(env: &Env) -> Option<BytesN<1952>> {
    env.storage().persistent().get(&OgDataKey::PqRootKey)
}

pub fn write_pq_root_key(env: &Env, pk: &BytesN<1952>) {
    let key = OgDataKey::PqRootKey;
    env.storage().persistent().set(&key, pk);
    bump_persistent_long(env, &key);
    bump_instance(env);
}

pub fn touch_pq_root_key(env: &Env) {
    let key = OgDataKey::PqRootKey;
    if env.storage().persistent().has(&key) {
        bump_persistent_long(env, &key);
    }
}

pub fn read_mandate(env: &Env, agent: &Address) -> Option<OgMandate> {
    env.storage()
        .persistent()
        .get(&OgDataKey::Mandate(agent.clone()))
}

pub fn write_mandate(env: &Env, mandate: &OgMandate) {
    let key = OgDataKey::Mandate(mandate.agent.clone());
    env.storage().persistent().set(&key, mandate);
    bump_persistent_long(env, &key);
    bump_instance(env);
}

pub fn read_tenant_balance(env: &Env, tenant_id: u64) -> i128 {
    env.storage()
        .persistent()
        .get(&OgDataKey::TenantBal(tenant_id))
        .unwrap_or(0)
}

pub fn write_tenant_balance(env: &Env, tenant_id: u64, balance: i128) {
    let key = OgDataKey::TenantBal(tenant_id);
    env.storage().persistent().set(&key, &balance);
    bump_persistent_long(env, &key);
    bump_instance(env);
}

pub fn is_nonce_used(env: &Env, agent: &Address, nonce: u64) -> bool {
    env.storage()
        .persistent()
        .has(&OgDataKey::UsedNonce(agent.clone(), nonce))
}

pub fn mark_nonce_used(env: &Env, agent: &Address, nonce: u64) {
    let key = OgDataKey::UsedNonce(agent.clone(), nonce);
    env.storage().persistent().set(&key, &true);
    bump_persistent_med(env, &key);
    bump_instance(env);
}

pub fn is_attested(env: &Env, tx_id: &BytesN<32>, ev_idx: u32) -> bool {
    env.storage()
        .persistent()
        .has(&OgDataKey::AttestedTx(tx_id.clone(), ev_idx))
}

pub fn mark_attested(env: &Env, tx_id: &BytesN<32>, ev_idx: u32) {
    let key = OgDataKey::AttestedTx(tx_id.clone(), ev_idx);
    env.storage().persistent().set(&key, &true);
    bump_persistent_long(env, &key);
    bump_instance(env);
}

pub fn read_escrow(env: &Env, quote_hash: &BytesN<32>) -> Option<OgEscrow> {
    env.storage()
        .persistent()
        .get(&OgDataKey::Escrow(quote_hash.clone()))
}

pub fn write_escrow(env: &Env, escrow: &OgEscrow) {
    let key = OgDataKey::Escrow(escrow.quote_hash.clone());
    env.storage().persistent().set(&key, escrow);
    bump_persistent_med(env, &key);
    bump_instance(env);
}

pub fn read_receipt(env: &Env, quote_hash: &BytesN<32>) -> Option<OgSettlementReceipt> {
    env.storage()
        .persistent()
        .get(&OgDataKey::Receipt(quote_hash.clone()))
}

pub fn write_receipt(env: &Env, receipt: &OgSettlementReceipt) {
    let key = OgDataKey::Receipt(receipt.quote_hash.clone());
    env.storage().persistent().set(&key, receipt);
    bump_persistent_med(env, &key);
    bump_instance(env);
}
