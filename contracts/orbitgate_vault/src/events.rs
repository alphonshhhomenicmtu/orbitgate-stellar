use soroban_sdk::{contractevent, Address, BytesN};

use crate::types::OgEscrowStatus;

#[contractevent(topics = ["og_init"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OgInitEvent {
    #[topic]
    pub owner: Address,
    pub token: Address,
    pub pq_key_configured: bool,
}

#[contractevent(topics = ["og_pause"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OgVaultPausedEvent {
    #[topic]
    pub owner: Address,
    pub paused: bool,
}

#[contractevent(topics = ["og_dep"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OgDepositEvent {
    #[topic]
    pub tenant_id: u64,
    pub from: Address,
    pub amount: i128,
    pub attested: bool,
}

#[contractevent(topics = ["og_mand"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OgMandateEvent {
    #[topic]
    pub agent: Address,
    #[topic]
    pub tenant_id: u64,
    pub per_call_cap: i128,
    pub window_cap: i128,
    pub lifetime_cap: i128,
    pub active: bool,
    pub pq_authorized: bool,
}

#[contractevent(topics = ["og_settl"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OgSettleEvent {
    #[topic]
    pub agent: Address,
    #[topic]
    pub merchant: Address,
    pub quote_hash: BytesN<32>,
    pub tenant_id: u64,
    pub amount: i128,
    pub nonce: u64,
}

#[contractevent(topics = ["og_escr"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OgEscrowEvent {
    #[topic]
    pub quote_hash: BytesN<32>,
    pub tenant_id: u64,
    pub agent: Address,
    pub merchant: Address,
    pub amount: i128,
    pub status: OgEscrowStatus,
    pub reason_code: u32,
}

#[contractevent(topics = ["og_revk"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OgRevokeEvent {
    #[topic]
    pub agent: Address,
    #[topic]
    pub actor: Address,
}

#[contractevent(topics = ["og_rot"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OgOwnerRotatedEvent {
    #[topic]
    pub old_owner: Address,
    #[topic]
    pub new_owner: Address,
    pub rotation_nonce: u64,
}

#[contractevent(topics = ["og_wdrw"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OgWithdrawEvent {
    #[topic]
    pub tenant_id: u64,
    pub to: Address,
    pub amount: i128,
}
