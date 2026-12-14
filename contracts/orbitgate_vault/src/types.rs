use soroban_sdk::{contracttype, Address, BytesN, Vec};

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OgVaultConfig {
    pub owner: Address,
    pub token: Address,
    pub paused: bool,
    pub rotation_nonce: u64,
    pub pq_mandate_nonce: u64,
    pub pq_key_configured: bool,
    pub total_deposited: i128,
    pub total_tenant_balance: i128,
    pub total_escrowed: i128,
    pub total_settled: i128,
    pub total_withdrawn: i128,
    pub total_refunded: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OgMandate {
    pub agent: Address,
    pub tenant_id: u64,
    pub per_call_cap: i128,
    pub window_cap: i128,
    pub window_s: u64,
    pub lifetime_cap: i128,
    pub window_spent: i128,
    pub window_start_s: u64,
    pub lifetime_spent: i128,
    pub allowed_merchants: Vec<Address>,
    pub escrow_dispute_s: u64,
    pub active: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OgQuote {
    pub quote_hash: BytesN<32>,
    pub merchant: Address,
    pub amount: i128,
    pub nonce: u64,
    pub expires_at_s: u64,
    pub resource_uri_hash: BytesN<32>,
}

#[contracttype]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum OgEscrowStatus {
    Open,
    Released,
    Refunded,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OgEscrow {
    pub quote_hash: BytesN<32>,
    pub tenant_id: u64,
    pub agent: Address,
    pub merchant: Address,
    pub amount: i128,
    pub opened_at_s: u64,
    pub deadline_s: u64,
    pub status: OgEscrowStatus,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OgSettlementReceipt {
    pub quote_hash: BytesN<32>,
    pub tenant_id: u64,
    pub agent: Address,
    pub merchant: Address,
    pub amount: i128,
    pub settled_at_s: u64,
    pub via_escrow: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OgConservationSnapshot {
    pub sac_balance: i128,
    pub tracked_liabilities: i128,
    pub unattributed_surplus: i128,
    pub accounting_balanced: bool,
    pub solvent: bool,
}
