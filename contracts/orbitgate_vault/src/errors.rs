use soroban_sdk::contracterror;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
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
