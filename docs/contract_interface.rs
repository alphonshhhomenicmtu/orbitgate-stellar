#[soroban_sdk::contractargs(name = "Args")]
#[soroban_sdk::contractclient(name = "Client")]
pub trait Contract {
    fn init(
        env: soroban_sdk::Env,
        owner: soroban_sdk::Address,
        token: soroban_sdk::Address,
        pq_root_pubkey: Option<soroban_sdk::BytesN<1952>>,
    ) -> Result<(), OgError>;
    fn deposit(
        env: soroban_sdk::Env,
        from: soroban_sdk::Address,
        to_muxed: soroban_sdk::MuxedAddress,
        amount: i128,
    ) -> Result<i128, OgError>;
    fn get_config(env: soroban_sdk::Env) -> Result<OgVaultConfig, OgError>;
    fn get_escrow(
        env: soroban_sdk::Env,
        quote_hash: soroban_sdk::BytesN<32>,
    ) -> Option<OgEscrow>;
    fn set_paused(env: soroban_sdk::Env, paused: bool) -> Result<(), OgError>;
    fn get_mandate(
        env: soroban_sdk::Env,
        agent: soroban_sdk::Address,
    ) -> Option<OgMandate>;
    fn get_receipt(
        env: soroban_sdk::Env,
        quote_hash: soroban_sdk::BytesN<32>,
    ) -> Option<OgSettlementReceipt>;
    fn settle_x402(
        env: soroban_sdk::Env,
        agent: soroban_sdk::Address,
        quote: OgQuote,
    ) -> Result<OgSettlementReceipt, OgError>;
    fn get_pq_pubkey(env: soroban_sdk::Env) -> Option<soroban_sdk::BytesN<1952>>;
    fn refund_escrow(
        env: soroban_sdk::Env,
        quote_hash: soroban_sdk::BytesN<32>,
        reason_code: u32,
    ) -> Result<i128, OgError>;
    fn release_escrow(
        env: soroban_sdk::Env,
        caller: soroban_sdk::Address,
        quote_hash: soroban_sdk::BytesN<32>,
    ) -> Result<OgSettlementReceipt, OgError>;
    fn revoke_mandate(
        env: soroban_sdk::Env,
        agent: soroban_sdk::Address,
    ) -> Result<(), OgError>;
    fn upsert_mandate(
        env: soroban_sdk::Env,
        agent: soroban_sdk::Address,
        tenant_id: u64,
        per_call_cap: i128,
        window_cap: i128,
        window_s: u64,
        lifetime_cap: i128,
        allowed_merchants: soroban_sdk::Vec<soroban_sdk::Address>,
        escrow_dispute_s: u64,
    ) -> Result<(), OgError>;
    fn rotate_owner_pq(
        env: soroban_sdk::Env,
        new_owner: soroban_sdk::Address,
        expires_at_s: u64,
        ml_dsa_sig: soroban_sdk::BytesN<3309>,
    ) -> Result<(), OgError>;
    fn withdraw_unused(
        env: soroban_sdk::Env,
        to: soroban_sdk::Address,
        tenant_id: u64,
        amount: i128,
    ) -> Result<i128, OgError>;
    fn get_conservation(
        env: soroban_sdk::Env,
    ) -> Result<OgConservationSnapshot, OgError>;
    fn open_escrow_x402(
        env: soroban_sdk::Env,
        agent: soroban_sdk::Address,
        quote: OgQuote,
    ) -> Result<OgEscrow, OgError>;
    fn compute_quote_hash(
        env: soroban_sdk::Env,
        agent: soroban_sdk::Address,
        merchant: soroban_sdk::Address,
        amount: i128,
        nonce: u64,
        expires_at_s: u64,
        resource_uri_hash: soroban_sdk::BytesN<32>,
    ) -> soroban_sdk::BytesN<32>;
    fn get_tenant_balance(env: soroban_sdk::Env, tenant_id: u64) -> i128;
    fn attest_muxed_deposit(
        env: soroban_sdk::Env,
        tx_id: soroban_sdk::BytesN<32>,
        ev_idx: u32,
        to_muxed: soroban_sdk::MuxedAddress,
        amount: i128,
    ) -> Result<i128, OgError>;
    fn authorize_mandate_pq(
        env: soroban_sdk::Env,
        agent: soroban_sdk::Address,
        tenant_id: u64,
        per_call_cap: i128,
        window_cap: i128,
        window_s: u64,
        lifetime_cap: i128,
        allowed_merchants: soroban_sdk::Vec<soroban_sdk::Address>,
        escrow_dispute_s: u64,
        expires_at_s: u64,
        ml_dsa_sig: soroban_sdk::BytesN<3309>,
    ) -> Result<(), OgError>;
    fn compute_pq_rotate_payload(
        env: soroban_sdk::Env,
        new_owner: soroban_sdk::Address,
        rotation_nonce: u64,
        expires_at_s: u64,
    ) -> soroban_sdk::Bytes;
    fn compute_pq_mandate_payload(
        env: soroban_sdk::Env,
        agent: soroban_sdk::Address,
        tenant_id: u64,
        per_call_cap: i128,
        window_cap: i128,
        window_s: u64,
        lifetime_cap: i128,
        allowed_merchants: soroban_sdk::Vec<soroban_sdk::Address>,
        escrow_dispute_s: u64,
        pq_mandate_nonce: u64,
        expires_at_s: u64,
    ) -> soroban_sdk::Bytes;
}
#[soroban_sdk::contracttype]
#[derive(Debug, Clone, Eq, PartialEq, Ord, PartialOrd)]
pub struct OgQuote {
    pub amount: i128,
    pub expires_at_s: u64,
    pub merchant: soroban_sdk::Address,
    pub nonce: u64,
    pub quote_hash: soroban_sdk::BytesN<32>,
    pub resource_uri_hash: soroban_sdk::BytesN<32>,
}
#[soroban_sdk::contracttype]
#[derive(Debug, Clone, Eq, PartialEq, Ord, PartialOrd)]
pub struct OgEscrow {
    pub agent: soroban_sdk::Address,
    pub amount: i128,
    pub deadline_s: u64,
    pub merchant: soroban_sdk::Address,
    pub opened_at_s: u64,
    pub quote_hash: soroban_sdk::BytesN<32>,
    pub status: OgEscrowStatus,
    pub tenant_id: u64,
}
#[soroban_sdk::contracttype]
#[derive(Debug, Clone, Eq, PartialEq, Ord, PartialOrd)]
pub struct OgMandate {
    pub active: bool,
    pub agent: soroban_sdk::Address,
    pub allowed_merchants: soroban_sdk::Vec<soroban_sdk::Address>,
    pub escrow_dispute_s: u64,
    pub lifetime_cap: i128,
    pub lifetime_spent: i128,
    pub per_call_cap: i128,
    pub tenant_id: u64,
    pub window_cap: i128,
    pub window_s: u64,
    pub window_spent: i128,
    pub window_start_s: u64,
}
#[soroban_sdk::contracttype]
#[derive(Debug, Clone, Eq, PartialEq, Ord, PartialOrd)]
pub struct OgVaultConfig {
    pub owner: soroban_sdk::Address,
    pub paused: bool,
    pub pq_key_configured: bool,
    pub pq_mandate_nonce: u64,
    pub rotation_nonce: u64,
    pub token: soroban_sdk::Address,
    pub total_deposited: i128,
    pub total_escrowed: i128,
    pub total_refunded: i128,
    pub total_settled: i128,
    pub total_tenant_balance: i128,
    pub total_withdrawn: i128,
}
#[soroban_sdk::contracttype]
#[derive(Debug, Clone, Eq, PartialEq, Ord, PartialOrd)]
pub struct OgSettlementReceipt {
    pub agent: soroban_sdk::Address,
    pub amount: i128,
    pub merchant: soroban_sdk::Address,
    pub quote_hash: soroban_sdk::BytesN<32>,
    pub settled_at_s: u64,
    pub tenant_id: u64,
    pub via_escrow: bool,
}
#[soroban_sdk::contracttype]
#[derive(Debug, Clone, Eq, PartialEq, Ord, PartialOrd)]
pub struct OgConservationSnapshot {
    pub accounting_balanced: bool,
    pub sac_balance: i128,
    pub solvent: bool,
    pub tracked_liabilities: i128,
    pub unattributed_surplus: i128,
}
#[soroban_sdk::contracttype]
#[derive(Debug, Clone, Eq, PartialEq, Ord, PartialOrd)]
pub enum OgEscrowStatus {
    Open,
    Released,
    Refunded,
}
#[soroban_sdk::contracterror]
#[derive(Debug, Copy, Clone, Eq, PartialEq, Ord, PartialOrd)]
pub enum OgError {
    AlreadyInitialized = 1001,
    VaultPaused = 1002,
    MandateNotFound = 1003,
    MandateRevoked = 1004,
    InvalidAmount = 1005,
    MerchantNotAllowed = 1006,
    NonceReplayed = 1007,
    QuoteExpired = 1008,
    PerCallCapExceeded = 1009,
    WindowCapExceeded = 1010,
    LifetimeCapExceeded = 1011,
    QuoteHashMismatch = 1012,
    InsufficientTenantBalance = 1013,
    EscrowNotFound = 1014,
    EscrowNotOpen = 1015,
    DisputeWindowActive = 1016,
    DisputeWindowClosed = 1017,
    InvalidPolicyParams = 1018,
    PqKeyNotConfigured = 1019,
    InvalidDepositTarget = 1020,
    InvalidPqContext = 1021,
    QuoteTtlTooLong = 1022,
    Unauthorized = 1023,
    DuplicateAttestation = 1024,
    InsufficientSurplus = 1025,
    ArithmeticOverflow = 1026,
    NotInitialized = 1027,
}
#[soroban_sdk::contractevent(topics = ["og_init"], data_format = "map")]
#[derive(Debug, Clone, Eq, PartialEq, Ord, PartialOrd)]
pub struct OgInitEvent {
    #[topic]
    pub owner: soroban_sdk::Address,
    pub token: soroban_sdk::Address,
    pub pq_key_configured: bool,
}
#[soroban_sdk::contractevent(topics = ["og_escr"], data_format = "map")]
#[derive(Debug, Clone, Eq, PartialEq, Ord, PartialOrd)]
pub struct OgEscrowEvent {
    #[topic]
    pub quote_hash: soroban_sdk::BytesN<32>,
    pub tenant_id: u64,
    pub agent: soroban_sdk::Address,
    pub merchant: soroban_sdk::Address,
    pub amount: i128,
    pub status: OgEscrowStatus,
    pub reason_code: u32,
}
#[soroban_sdk::contractevent(topics = ["og_revk"], data_format = "map")]
#[derive(Debug, Clone, Eq, PartialEq, Ord, PartialOrd)]
pub struct OgRevokeEvent {
    #[topic]
    pub agent: soroban_sdk::Address,
    #[topic]
    pub actor: soroban_sdk::Address,
}
#[soroban_sdk::contractevent(topics = ["og_settl"], data_format = "map")]
#[derive(Debug, Clone, Eq, PartialEq, Ord, PartialOrd)]
pub struct OgSettleEvent {
    #[topic]
    pub agent: soroban_sdk::Address,
    #[topic]
    pub merchant: soroban_sdk::Address,
    pub quote_hash: soroban_sdk::BytesN<32>,
    pub tenant_id: u64,
    pub amount: i128,
    pub nonce: u64,
}
#[soroban_sdk::contractevent(topics = ["og_dep"], data_format = "map")]
#[derive(Debug, Clone, Eq, PartialEq, Ord, PartialOrd)]
pub struct OgDepositEvent {
    #[topic]
    pub tenant_id: u64,
    pub from: soroban_sdk::Address,
    pub amount: i128,
    pub attested: bool,
}
#[soroban_sdk::contractevent(topics = ["og_mand"], data_format = "map")]
#[derive(Debug, Clone, Eq, PartialEq, Ord, PartialOrd)]
pub struct OgMandateEvent {
    #[topic]
    pub agent: soroban_sdk::Address,
    #[topic]
    pub tenant_id: u64,
    pub per_call_cap: i128,
    pub window_cap: i128,
    pub lifetime_cap: i128,
    pub active: bool,
    pub pq_authorized: bool,
}
#[soroban_sdk::contractevent(topics = ["og_wdrw"], data_format = "map")]
#[derive(Debug, Clone, Eq, PartialEq, Ord, PartialOrd)]
pub struct OgWithdrawEvent {
    #[topic]
    pub tenant_id: u64,
    pub to: soroban_sdk::Address,
    pub amount: i128,
}
#[soroban_sdk::contractevent(topics = ["og_pause"], data_format = "map")]
#[derive(Debug, Clone, Eq, PartialEq, Ord, PartialOrd)]
pub struct OgVaultPausedEvent {
    #[topic]
    pub owner: soroban_sdk::Address,
    pub paused: bool,
}
#[soroban_sdk::contractevent(topics = ["og_rot"], data_format = "map")]
#[derive(Debug, Clone, Eq, PartialEq, Ord, PartialOrd)]
pub struct OgOwnerRotatedEvent {
    #[topic]
    pub old_owner: soroban_sdk::Address,
    #[topic]
    pub new_owner: soroban_sdk::Address,
    pub rotation_nonce: u64,
}

