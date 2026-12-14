#![cfg(test)]

extern crate std;

use ml_dsa::{Keypair, MlDsa65, Seed, SigningKey};
use soroban_sdk::{
    testutils::{Address as _, Ledger, MockAuth, MockAuthInvoke, MuxedAddress as _},
    token::{StellarAssetClient, TokenClient},
    vec, Address, Bytes, BytesN, Env, IntoVal, MuxedAddress, Vec,
};

use crate::errors::OgError;
use crate::types::{OgEscrowStatus, OgQuote};
use crate::{
    OrbitGateVault, OrbitGateVaultClient, MAX_QUOTE_TTL_S, PQ_CONTEXT_MANDATE, PQ_CONTEXT_ROTATE,
};

const XLM: i128 = 10_000_000;
const BASE_TS: u64 = 1_765_728_000;

struct TestFixture<'a> {
    env: Env,
    vault_id: Address,
    client: OrbitGateVaultClient<'a>,
    token_id: Address,
    token: TokenClient<'a>,
    owner: Address,
    agent: Address,
    merchant: Address,
    stranger: Address,
    pq_sk: SigningKey<MlDsa65>,
    pq_pk: BytesN<1952>,
}

fn make_pq_keypair(seed_byte: u8) -> (SigningKey<MlDsa65>, BytesN<1952>) {
    let seed = Seed::from([seed_byte; 32]);
    let sk = SigningKey::<MlDsa65>::from_seed(&seed);
    let vk_bytes = sk.verifying_key().encode();
    let mut pk_arr = [0_u8; 1952];
    pk_arr.copy_from_slice(vk_bytes.as_slice());
    (sk, BytesN::from_array(&Env::default(), &pk_arr))
}

fn sign_ml_dsa_65(
    env: &Env,
    sk: &SigningKey<MlDsa65>,
    payload: &Bytes,
    ctx: &[u8],
) -> BytesN<3309> {
    let mut msg_vec = std::vec![0_u8; payload.len() as usize];
    payload.copy_into_slice(&mut msg_vec);
    let sig = sk
        .expanded_key()
        .sign_deterministic(&msg_vec, ctx)
        .expect("deterministic ml-dsa-65 signing should succeed");
    let enc = sig.encode();
    let mut sig_arr = [0_u8; 3309];
    sig_arr.copy_from_slice(enc.as_slice());
    BytesN::from_array(env, &sig_arr)
}

fn setup_fixture(with_pq: bool) -> TestFixture<'static> {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|li| {
        li.timestamp = BASE_TS;
        li.sequence_number = 100;
    });

    let owner = Address::generate(&env);
    let agent = Address::generate(&env);
    let merchant = Address::generate(&env);
    let stranger = Address::generate(&env);
    let sac_admin = Address::generate(&env);

    let sac = env.register_stellar_asset_contract_v2(sac_admin);
    let token_id = sac.address();
    let token = TokenClient::new(&env, &token_id);
    let token_admin_client = StellarAssetClient::new(&env, &token_id);
    token_admin_client.mint(&owner, &(2_000 * XLM));
    token_admin_client.mint(&stranger, &(1_000 * XLM));

    let vault_id = env.register(OrbitGateVault, ());
    let client = OrbitGateVaultClient::new(&env, &vault_id);

    let seed = Seed::from([0x42_u8; 32]);
    let pq_sk = SigningKey::<MlDsa65>::from_seed(&seed);
    let vk_bytes = pq_sk.verifying_key().encode();
    let mut pk_arr = [0_u8; 1952];
    pk_arr.copy_from_slice(vk_bytes.as_slice());
    let pq_pk = BytesN::from_array(&env, &pk_arr);

    let pk_opt = if with_pq { Some(pq_pk.clone()) } else { None };
    client.init(&owner, &token_id, &pk_opt);

    // Leak env handle lifetimes safely inside test helper by returning owned client bound to cloned env.
    let client_owned = OrbitGateVaultClient::new(&env, &vault_id);
    let token_owned = TokenClient::new(&env, &token_id);
    let _ = (client, token, token_admin_client);

    TestFixture {
        env,
        vault_id,
        client: client_owned,
        token_id,
        token: token_owned,
        owner,
        agent,
        merchant,
        stranger,
        pq_sk,
        pq_pk,
    }
}

fn make_quote(
    f: &TestFixture<'_>,
    merchant: &Address,
    amount: i128,
    nonce: u64,
    expires_at_s: u64,
    uri_byte: u8,
) -> OgQuote {
    let uri_hash = BytesN::from_array(&f.env, &[uri_byte; 32]);
    let qh = f.client.compute_quote_hash(
        &f.agent,
        merchant,
        &amount,
        &nonce,
        &expires_at_s,
        &uri_hash,
    );
    OgQuote {
        quote_hash: qh,
        merchant: merchant.clone(),
        amount,
        nonce,
        expires_at_s,
        resource_uri_hash: uri_hash,
    }
}

fn setup_default_mandate(f: &TestFixture<'_>, tenant_id: u64) {
    let allowed = vec![&f.env, f.merchant.clone()];
    f.client.upsert_mandate(
        &f.agent,
        &tenant_id,
        &(10 * XLM),
        &(25 * XLM),
        &60,
        &(100 * XLM),
        &allowed,
        &30,
    );
}

#[test]
fn test_init_and_double_init_rejected() {
    let f = setup_fixture(true);
    let cfg = f.client.get_config();
    assert_eq!(cfg.owner, f.owner);
    assert_eq!(cfg.token, f.token_id);
    assert!(!cfg.paused);
    assert!(cfg.pq_key_configured);
    assert_eq!(f.client.get_pq_pubkey(), Some(f.pq_pk.clone()));

    let err = f
        .client
        .try_init(&f.owner, &f.token_id, &None)
        .unwrap_err()
        .unwrap();
    assert_eq!(err, OgError::AlreadyInitialized);
}

#[test]
fn test_cap84_muxed_deposit_and_unmuxed_fallback() {
    let f = setup_fixture(true);
    let muxed_42 = MuxedAddress::new(f.vault_id.clone(), 42);
    let new_bal = f.client.deposit(&f.owner, &muxed_42, &(500 * XLM));
    assert_eq!(new_bal, 500 * XLM);
    assert_eq!(f.client.get_tenant_balance(&42), 500 * XLM);

    // Non-muxed contract target falls back safely to tenant_id = 0 without panic.
    let unmuxed: MuxedAddress = (&f.vault_id).into();
    assert!(unmuxed.id().is_none());
    let bal0 = f.client.deposit(&f.owner, &unmuxed, &(25 * XLM));
    assert_eq!(bal0, 25 * XLM);
    assert_eq!(f.client.get_tenant_balance(&0), 25 * XLM);
    assert_eq!(f.client.get_tenant_balance(&42), 500 * XLM);

    let snap = f.client.get_conservation();
    assert!(snap.accounting_balanced);
    assert!(snap.solvent);
    assert_eq!(snap.sac_balance, 525 * XLM);
    assert_eq!(snap.unattributed_surplus, 0);
}

#[test]
fn test_cap84_deposit_rejects_wrong_target_and_invalid_amount() {
    let f = setup_fixture(true);
    let wrong_target = MuxedAddress::new(f.merchant.clone(), 42);
    let err = f
        .client
        .try_deposit(&f.owner, &wrong_target, &(10 * XLM))
        .unwrap_err()
        .unwrap();
    assert_eq!(err, OgError::InvalidDepositTarget);

    let muxed_42 = MuxedAddress::new(f.vault_id.clone(), 42);
    let err_zero = f
        .client
        .try_deposit(&f.owner, &muxed_42, &0)
        .unwrap_err()
        .unwrap();
    assert_eq!(err_zero, OgError::InvalidAmount);

    let err_neg = f
        .client
        .try_deposit(&f.owner, &muxed_42, &(-5 * XLM))
        .unwrap_err()
        .unwrap();
    assert_eq!(err_neg, OgError::InvalidAmount);
}

#[test]
fn test_cap84_passive_attest_muxed_deposit_surplus_and_dedup() {
    let f = setup_fixture(true);
    let muxed_77 = MuxedAddress::new(f.vault_id.clone(), 77);
    let tx_id = BytesN::from_array(&f.env, &[0xAA_u8; 32]);

    // Before any passive SAC transfer arrives, attestation must reject insufficient surplus.
    let err_no_surplus = f
        .client
        .try_attest_muxed_deposit(&tx_id, &0, &muxed_77, &(50 * XLM))
        .unwrap_err()
        .unwrap();
    assert_eq!(err_no_surplus, OgError::InsufficientSurplus);

    // Direct passive CAP-84 transfer to W... without calling vault::deposit.
    f.token.transfer(&f.stranger, &muxed_77, &(100 * XLM));
    let pre_snap = f.client.get_conservation();
    assert_eq!(pre_snap.unattributed_surplus, 100 * XLM);

    // Attesting more than surplus fails.
    let err_too_big = f
        .client
        .try_attest_muxed_deposit(&tx_id, &0, &muxed_77, &(101 * XLM))
        .unwrap_err()
        .unwrap();
    assert_eq!(err_too_big, OgError::InsufficientSurplus);

    // Exact attestation succeeds.
    let bal = f
        .client
        .attest_muxed_deposit(&tx_id, &0, &muxed_77, &(100 * XLM));
    assert_eq!(bal, 100 * XLM);
    assert_eq!(f.client.get_tenant_balance(&77), 100 * XLM);
    assert_eq!(f.client.get_conservation().unattributed_surplus, 0);

    // Replaying exact (tx_id, ev_idx) fails even if new surplus arrives.
    f.token.transfer(&f.stranger, &muxed_77, &(100 * XLM));
    let err_dup = f
        .client
        .try_attest_muxed_deposit(&tx_id, &0, &muxed_77, &(50 * XLM))
        .unwrap_err()
        .unwrap();
    assert_eq!(err_dup, OgError::DuplicateAttestation);

    // Different ev_idx on new surplus succeeds.
    let bal2 = f
        .client
        .attest_muxed_deposit(&tx_id, &1, &muxed_77, &(100 * XLM));
    assert_eq!(bal2, 200 * XLM);
}

#[test]
fn test_upsert_mandate_validation_and_accumulator_preservation() {
    let f = setup_fixture(true);
    let muxed_42 = MuxedAddress::new(f.vault_id.clone(), 42);
    f.client.deposit(&f.owner, &muxed_42, &(500 * XLM));

    // Invalid policy parameters rejected.
    let empty_merchants: Vec<Address> = Vec::new(&f.env);
    assert_eq!(
        f.client
            .try_upsert_mandate(
                &f.agent,
                &42,
                &(10 * XLM),
                &(25 * XLM),
                &60,
                &(100 * XLM),
                &empty_merchants,
                &30,
            )
            .unwrap_err()
            .unwrap(),
        OgError::InvalidPolicyParams
    );

    let allowed = vec![&f.env, f.merchant.clone()];
    // window_cap < per_call_cap rejected.
    assert_eq!(
        f.client
            .try_upsert_mandate(
                &f.agent,
                &42,
                &(20 * XLM),
                &(10 * XLM),
                &60,
                &(100 * XLM),
                &allowed,
                &30,
            )
            .unwrap_err()
            .unwrap(),
        OgError::InvalidPolicyParams
    );

    // window_s == 0 rejected.
    assert_eq!(
        f.client
            .try_upsert_mandate(
                &f.agent,
                &42,
                &(10 * XLM),
                &(25 * XLM),
                &0,
                &(100 * XLM),
                &allowed,
                &30,
            )
            .unwrap_err()
            .unwrap(),
        OgError::InvalidPolicyParams
    );

    setup_default_mandate(&f, 42);
    let q1 = make_quote(&f, &f.merchant, 8 * XLM, 1, BASE_TS + 300, 1);
    f.client.settle_x402(&f.agent, &q1);

    // Updating mandate caps MUST preserve window_spent and lifetime_spent.
    f.client.upsert_mandate(
        &f.agent,
        &42,
        &(15 * XLM),
        &(30 * XLM),
        &60,
        &(120 * XLM),
        &allowed,
        &30,
    );
    let updated = f.client.get_mandate(&f.agent).unwrap();
    assert_eq!(updated.window_spent, 8 * XLM);
    assert_eq!(updated.lifetime_spent, 8 * XLM);
    assert_eq!(updated.window_start_s, BASE_TS);
}

#[test]
fn test_settle_x402_guards_replay_caps_expiry_and_merchant() {
    let f = setup_fixture(true);
    let muxed_42 = MuxedAddress::new(f.vault_id.clone(), 42);
    f.client.deposit(&f.owner, &muxed_42, &(30 * XLM));
    setup_default_mandate(&f, 42);

    // Happy path: 5 XLM settle.
    let q1 = make_quote(&f, &f.merchant, 5 * XLM, 1, BASE_TS + 300, 1);
    let receipt = f.client.settle_x402(&f.agent, &q1);
    assert_eq!(receipt.amount, 5 * XLM);
    assert!(!receipt.via_escrow);
    assert_eq!(f.client.get_receipt(&q1.quote_hash), Some(receipt));
    assert_eq!(f.token.balance(&f.merchant), 5 * XLM);
    assert_eq!(f.client.get_tenant_balance(&42), 25 * XLM);

    // Replay nonce 1 -> 1007.
    assert_eq!(
        f.client
            .try_settle_x402(&f.agent, &q1)
            .unwrap_err()
            .unwrap(),
        OgError::NonceReplayed
    );

    // Over per-call cap (15 XLM > 10 XLM) -> 1009.
    let q_over_call = make_quote(&f, &f.merchant, 15 * XLM, 2, BASE_TS + 300, 2);
    assert_eq!(
        f.client
            .try_settle_x402(&f.agent, &q_over_call)
            .unwrap_err()
            .unwrap(),
        OgError::PerCallCapExceeded
    );

    // Expired quote -> 1008.
    let q_exp = make_quote(&f, &f.merchant, 5 * XLM, 3, BASE_TS - 1, 3);
    assert_eq!(
        f.client
            .try_settle_x402(&f.agent, &q_exp)
            .unwrap_err()
            .unwrap(),
        OgError::QuoteExpired
    );

    // TTL too long (> 3600s) -> 1022.
    let q_long = make_quote(
        &f,
        &f.merchant,
        5 * XLM,
        4,
        BASE_TS + MAX_QUOTE_TTL_S + 1,
        4,
    );
    assert_eq!(
        f.client
            .try_settle_x402(&f.agent, &q_long)
            .unwrap_err()
            .unwrap(),
        OgError::QuoteTtlTooLong
    );

    // Tampered quote hash -> 1012.
    let mut q_bad_hash = make_quote(&f, &f.merchant, 5 * XLM, 5, BASE_TS + 300, 5);
    q_bad_hash.quote_hash = BytesN::from_array(&f.env, &[0xFF_u8; 32]);
    assert_eq!(
        f.client
            .try_settle_x402(&f.agent, &q_bad_hash)
            .unwrap_err()
            .unwrap(),
        OgError::QuoteHashMismatch
    );

    // Unlisted merchant -> 1006.
    let q_bad_m = make_quote(&f, &f.stranger, 5 * XLM, 6, BASE_TS + 300, 6);
    assert_eq!(
        f.client
            .try_settle_x402(&f.agent, &q_bad_m)
            .unwrap_err()
            .unwrap(),
        OgError::MerchantNotAllowed
    );

    // Window cap (25 XLM): spend 10 + 10 = 25 total, then +1 fails with 1010.
    let q2 = make_quote(&f, &f.merchant, 10 * XLM, 10, BASE_TS + 300, 10);
    f.client.settle_x402(&f.agent, &q2);
    let q3 = make_quote(&f, &f.merchant, 10 * XLM, 11, BASE_TS + 300, 11);
    f.client.settle_x402(&f.agent, &q3);

    let q4 = make_quote(&f, &f.merchant, XLM, 12, BASE_TS + 300, 12);
    assert_eq!(
        f.client
            .try_settle_x402(&f.agent, &q4)
            .unwrap_err()
            .unwrap(),
        OgError::WindowCapExceeded
    );

    // Advance past 60s window; tenant only has 5 XLM left so 8 XLM fails with 1013.
    f.env.ledger().with_mut(|li| {
        li.timestamp = BASE_TS + 60;
        li.sequence_number += 12;
    });
    let q5 = make_quote(&f, &f.merchant, 8 * XLM, 13, BASE_TS + 360, 13);
    assert_eq!(
        f.client
            .try_settle_x402(&f.agent, &q5)
            .unwrap_err()
            .unwrap(),
        OgError::InsufficientTenantBalance
    );

    // Top up and test lifetime cap (100 XLM): lower lifetime cap to 28 XLM while 25 XLM already spent.
    f.client.deposit(&f.owner, &muxed_42, &(100 * XLM));
    let allowed = vec![&f.env, f.merchant.clone()];
    f.client.upsert_mandate(
        &f.agent,
        &42,
        &(10 * XLM),
        &(25 * XLM),
        &60,
        &(28 * XLM),
        &allowed,
        &30,
    );
    let q6 = make_quote(&f, &f.merchant, 5 * XLM, 14, BASE_TS + 360, 14);
    assert_eq!(
        f.client
            .try_settle_x402(&f.agent, &q6)
            .unwrap_err()
            .unwrap(),
        OgError::LifetimeCapExceeded
    );
}

#[test]
fn test_cap88_equal_timestamp_dt_zero_safety() {
    let f = setup_fixture(true);
    let muxed_42 = MuxedAddress::new(f.vault_id.clone(), 42);
    f.client.deposit(&f.owner, &muxed_42, &(500 * XLM));
    setup_default_mandate(&f, 42);

    // Two consecutive ledgers sharing IDENTICAL whole-second timestamp (dt == 0).
    let q1 = make_quote(&f, &f.merchant, 5 * XLM, 1, BASE_TS, 1);
    f.client.settle_x402(&f.agent, &q1);

    f.env.ledger().with_mut(|li| {
        li.sequence_number += 1;
        // Intentionally keep li.timestamp == BASE_TS (CAP-88 dt == 0)
    });
    let q2 = make_quote(&f, &f.merchant, 6 * XLM, 2, BASE_TS, 2);
    f.client.settle_x402(&f.agent, &q2);

    let m = f.client.get_mandate(&f.agent).unwrap();
    assert_eq!(m.window_spent, 11 * XLM);
    assert_eq!(m.lifetime_spent, 11 * XLM);
}

#[test]
fn test_cap88_strict_escrow_partition_release_and_refund() {
    let f = setup_fixture(true);
    let muxed_42 = MuxedAddress::new(f.vault_id.clone(), 42);
    f.client.deposit(&f.owner, &muxed_42, &(500 * XLM));
    setup_default_mandate(&f, 42);

    // Escrow 1: open at BASE_TS with dispute_s = 30 -> deadline D = BASE_TS + 30.
    let q1 = make_quote(&f, &f.merchant, 8 * XLM, 1, BASE_TS + 300, 11);
    let e1 = f.client.open_escrow_x402(&f.agent, &q1);
    assert_eq!(e1.status, OgEscrowStatus::Open);
    assert_eq!(e1.deadline_s, BASE_TS + 30);

    // At T = D - 1: refund MUST fail (1016), release MUST succeed.
    f.env.ledger().with_mut(|li| li.timestamp = BASE_TS + 29);
    assert_eq!(
        f.client
            .try_refund_escrow(&q1.quote_hash, &1)
            .unwrap_err()
            .unwrap(),
        OgError::DisputeWindowActive
    );
    let rec = f.client.release_escrow(&f.agent, &q1.quote_hash);
    assert!(rec.via_escrow);
    assert_eq!(f.token.balance(&f.merchant), 8 * XLM);
    assert_eq!(
        f.client.get_escrow(&q1.quote_hash).unwrap().status,
        OgEscrowStatus::Released
    );

    // Single-shot enforcement: second release or refund fails with 1015.
    assert_eq!(
        f.client
            .try_release_escrow(&f.agent, &q1.quote_hash)
            .unwrap_err()
            .unwrap(),
        OgError::EscrowNotOpen
    );
    f.env.ledger().with_mut(|li| li.timestamp = BASE_TS + 30);
    assert_eq!(
        f.client
            .try_refund_escrow(&q1.quote_hash, &2)
            .unwrap_err()
            .unwrap(),
        OgError::EscrowNotOpen
    );

    // Escrow 2: test exact boundary T == D.
    let q2 = make_quote(&f, &f.merchant, 7 * XLM, 2, BASE_TS + 300, 12);
    let e2 = f.client.open_escrow_x402(&f.agent, &q2);
    assert_eq!(e2.deadline_s, BASE_TS + 60);

    // Advance to exact deadline T == D: release MUST fail (1017), refund MUST succeed.
    f.env.ledger().with_mut(|li| li.timestamp = BASE_TS + 60);
    assert_eq!(
        f.client
            .try_release_escrow(&f.agent, &q2.quote_hash)
            .unwrap_err()
            .unwrap(),
        OgError::DisputeWindowClosed
    );
    let bal_after_refund = f.client.refund_escrow(&q2.quote_hash, &408);
    assert_eq!(bal_after_refund, 492 * XLM);
    assert_eq!(
        f.client.get_escrow(&q2.quote_hash).unwrap().status,
        OgEscrowStatus::Refunded
    );

    // Conservative lifetime_spent retains refunded escrow amount (8 + 7 = 15 XLM).
    assert_eq!(
        f.client.get_mandate(&f.agent).unwrap().lifetime_spent,
        15 * XLM
    );

    let snap = f.client.get_conservation();
    assert!(snap.accounting_balanced);
    assert!(snap.solvent);
    assert_eq!(snap.tracked_liabilities, 492 * XLM);
    assert_eq!(snap.sac_balance, 492 * XLM);
}

#[test]
fn test_revoke_pause_and_emergency_withdraw() {
    let f = setup_fixture(true);
    let muxed_42 = MuxedAddress::new(f.vault_id.clone(), 42);
    f.client.deposit(&f.owner, &muxed_42, &(100 * XLM));
    setup_default_mandate(&f, 42);

    // Pause blocks deposit and settle, but permits emergency withdraw_unused.
    f.client.set_paused(&true);
    assert_eq!(
        f.client
            .try_deposit(&f.owner, &muxed_42, &(10 * XLM))
            .unwrap_err()
            .unwrap(),
        OgError::VaultPaused
    );
    let q1 = make_quote(&f, &f.merchant, 5 * XLM, 1, BASE_TS + 300, 1);
    assert_eq!(
        f.client
            .try_settle_x402(&f.agent, &q1)
            .unwrap_err()
            .unwrap(),
        OgError::VaultPaused
    );
    let rem = f.client.withdraw_unused(&f.owner, &42, &(10 * XLM));
    assert_eq!(rem, 90 * XLM);

    // Unpause, then revoke mandate -> 1004.
    f.client.set_paused(&false);
    f.client.revoke_mandate(&f.agent);
    assert_eq!(
        f.client
            .try_settle_x402(&f.agent, &q1)
            .unwrap_err()
            .unwrap(),
        OgError::MandateRevoked
    );
}

#[test]
fn test_cap87_ml_dsa_65_rotate_owner_and_authorize_mandate() {
    let f = setup_fixture(true);
    let new_owner = Address::generate(&f.env);
    let exp = BASE_TS + 600;

    // 1. Rotate owner with valid FIPS 204 ML-DSA-65 signature over canonical payload.
    let rot_payload = f.client.compute_pq_rotate_payload(&new_owner, &0, &exp);
    let rot_sig = sign_ml_dsa_65(&f.env, &f.pq_sk, &rot_payload, PQ_CONTEXT_ROTATE);
    f.client.rotate_owner_pq(&new_owner, &exp, &rot_sig);

    let cfg = f.client.get_config();
    assert_eq!(cfg.owner, new_owner);
    assert_eq!(cfg.rotation_nonce, 1);

    // 2. Authorize mandate directly via FIPS 204 ML-DSA-65 signature.
    let allowed = vec![&f.env, f.merchant.clone()];
    let mand_payload = f.client.compute_pq_mandate_payload(
        &f.agent,
        &42,
        &(10 * XLM),
        &(25 * XLM),
        &60,
        &(100 * XLM),
        &allowed,
        &30,
        &0,
        &exp,
    );
    let mand_sig = sign_ml_dsa_65(&f.env, &f.pq_sk, &mand_payload, PQ_CONTEXT_MANDATE);
    f.client.authorize_mandate_pq(
        &f.agent,
        &42,
        &(10 * XLM),
        &(25 * XLM),
        &60,
        &(100 * XLM),
        &allowed,
        &30,
        &exp,
        &mand_sig,
    );
    assert_eq!(f.client.get_config().pq_mandate_nonce, 1);
    assert!(f.client.get_mandate(&f.agent).unwrap().active);

    // Expired PQ request rejects cleanly with QuoteExpired (1008) before verify.
    assert_eq!(
        f.client
            .try_rotate_owner_pq(&f.owner, &(BASE_TS - 1), &rot_sig)
            .unwrap_err()
            .unwrap(),
        OgError::QuoteExpired
    );

    // Unconfigured PQ key vault rejects cleanly with PqKeyNotConfigured (1019).
    let f_nopq = setup_fixture(false);
    let sig_nopq = BytesN::from_array(&f_nopq.env, &rot_sig.to_array());
    assert_eq!(
        f_nopq
            .client
            .try_rotate_owner_pq(&f_nopq.stranger, &(BASE_TS + 60), &sig_nopq)
            .unwrap_err()
            .unwrap(),
        OgError::PqKeyNotConfigured
    );
}

#[test]
#[should_panic]
fn test_cap87_ml_dsa_65_1bit_flip_rotate_aborts() {
    let f = setup_fixture(true);
    let new_owner = Address::generate(&f.env);
    let exp = BASE_TS + 600;
    let payload = f.client.compute_pq_rotate_payload(&new_owner, &0, &exp);
    let sig = sign_ml_dsa_65(&f.env, &f.pq_sk, &payload, PQ_CONTEXT_ROTATE);
    let mut flipped = sig.to_array();
    flipped[0] ^= 0x01;
    let bad_sig = BytesN::from_array(&f.env, &flipped);
    f.client.rotate_owner_pq(&new_owner, &exp, &bad_sig);
}

#[test]
#[should_panic]
fn test_cap87_ml_dsa_65_wrong_context_aborts() {
    let f = setup_fixture(true);
    let new_owner = Address::generate(&f.env);
    let exp = BASE_TS + 600;
    let payload = f.client.compute_pq_rotate_payload(&new_owner, &0, &exp);
    // Signed under mandate context instead of rotate context.
    let sig = sign_ml_dsa_65(&f.env, &f.pq_sk, &payload, PQ_CONTEXT_MANDATE);
    f.client.rotate_owner_pq(&new_owner, &exp, &sig);
}

#[test]
#[should_panic]
fn test_cap87_ml_dsa_65_replay_stale_rotation_nonce_aborts() {
    let f = setup_fixture(true);
    let new_owner = Address::generate(&f.env);
    let exp = BASE_TS + 600;
    let payload = f.client.compute_pq_rotate_payload(&new_owner, &0, &exp);
    let sig = sign_ml_dsa_65(&f.env, &f.pq_sk, &payload, PQ_CONTEXT_ROTATE);
    f.client.rotate_owner_pq(&new_owner, &exp, &sig);
    // Second call uses nonce=1 on-chain so the nonce=0 signature MUST fail.
    f.client.rotate_owner_pq(&new_owner, &exp, &sig);
}

#[test]
#[should_panic]
fn test_cap87_ml_dsa_65_1bit_flip_mandate_aborts() {
    let f = setup_fixture(true);
    let exp = BASE_TS + 600;
    let allowed = vec![&f.env, f.merchant.clone()];
    let payload = f.client.compute_pq_mandate_payload(
        &f.agent,
        &42,
        &(10 * XLM),
        &(25 * XLM),
        &60,
        &(100 * XLM),
        &allowed,
        &30,
        &0,
        &exp,
    );
    let sig = sign_ml_dsa_65(&f.env, &f.pq_sk, &payload, PQ_CONTEXT_MANDATE);
    let mut flipped = sig.to_array();
    flipped[100] ^= 0x80;
    let bad_sig = BytesN::from_array(&f.env, &flipped);
    f.client.authorize_mandate_pq(
        &f.agent,
        &42,
        &(10 * XLM),
        &(25 * XLM),
        &60,
        &(100 * XLM),
        &allowed,
        &30,
        &exp,
        &bad_sig,
    );
}

#[test]
fn test_checked_arithmetic_overflow_guards() {
    let f = setup_fixture(true);
    let muxed_42 = MuxedAddress::new(f.vault_id.clone(), 42);
    f.client.deposit(&f.owner, &muxed_42, &(100 * XLM));
    setup_default_mandate(&f, 42);

    // Near u64::MAX timestamp: validate_whole_sec_expiry hits checked_add overflow cleanly.
    f.env.ledger().with_mut(|li| li.timestamp = u64::MAX - 10);
    let q_ovf = make_quote(&f, &f.merchant, 5 * XLM, 1, u64::MAX, 9);
    assert_eq!(
        f.client
            .try_settle_x402(&f.agent, &q_ovf)
            .unwrap_err()
            .unwrap(),
        OgError::ArithmeticOverflow
    );

    // Verify helper does not create unused code warning.
    let (_sk2, pk2) = make_pq_keypair(0x99);
    assert_eq!(pk2.len(), 1952);
}

// ---- Negative Auth Harness (explicit env.mock_auths, ZERO mock_all_auths) ----

fn setup_no_mock_auths() -> (Env, Address, Address, Address, Address, Address, Address) {
    let env = Env::default();
    env.ledger().with_mut(|li| {
        li.timestamp = BASE_TS;
        li.sequence_number = 200;
    });

    let owner = Address::generate(&env);
    let agent = Address::generate(&env);
    let merchant = Address::generate(&env);
    let stranger = Address::generate(&env);
    let sac_admin = Address::generate(&env);

    let sac = env.register_stellar_asset_contract_v2(sac_admin);
    let token_id = sac.address();

    let vault_id = env.register(OrbitGateVault, ());
    let client = OrbitGateVaultClient::new(&env, &vault_id);

    // Bootstrap with explicit scoped mock_auths, never global mock_all_auths.
    env.mock_auths(&[MockAuth {
        address: &owner,
        invoke: &MockAuthInvoke {
            contract: &vault_id,
            fn_name: "init",
            args: (&owner, &token_id, Option::<BytesN<1952>>::None).into_val(&env),
            sub_invokes: &[],
        },
    }]);
    client.init(&owner, &token_id, &None);

    let sac_admin_addr = sac.address();
    let _ = sac_admin_addr;

    (env, vault_id, token_id, owner, agent, merchant, stranger)
}

#[test]
#[should_panic]
fn test_neg_auth_upsert_mandate_by_non_owner_panics() {
    let (env, vault_id, _token_id, _owner, agent, merchant, stranger) = setup_no_mock_auths();
    let client = OrbitGateVaultClient::new(&env, &vault_id);
    let allowed = vec![&env, merchant];

    // Stranger authorizes call instead of vault owner -> MUST panic.
    env.mock_auths(&[MockAuth {
        address: &stranger,
        invoke: &MockAuthInvoke {
            contract: &vault_id,
            fn_name: "upsert_mandate",
            args: (
                &agent,
                42_u64,
                10 * XLM,
                25 * XLM,
                60_u64,
                100 * XLM,
                &allowed,
                30_u64,
            )
                .into_val(&env),
            sub_invokes: &[],
        },
    }]);
    client.upsert_mandate(
        &agent,
        &42,
        &(10 * XLM),
        &(25 * XLM),
        &60,
        &(100 * XLM),
        &allowed,
        &30,
    );
}

#[test]
#[should_panic]
fn test_neg_auth_set_paused_by_stranger_panics() {
    let (env, vault_id, _token_id, _owner, _agent, _merchant, stranger) = setup_no_mock_auths();
    let client = OrbitGateVaultClient::new(&env, &vault_id);

    env.mock_auths(&[MockAuth {
        address: &stranger,
        invoke: &MockAuthInvoke {
            contract: &vault_id,
            fn_name: "set_paused",
            args: (true,).into_val(&env),
            sub_invokes: &[],
        },
    }]);
    client.set_paused(&true);
}

#[test]
#[should_panic]
fn test_neg_auth_settle_x402_without_agent_auth_panics() {
    let (env, vault_id, _token_id, owner, agent, merchant, _stranger) = setup_no_mock_auths();
    let client = OrbitGateVaultClient::new(&env, &vault_id);

    let uri_hash = BytesN::from_array(&env, &[7_u8; 32]);
    let qh = client.compute_quote_hash(
        &agent,
        &merchant,
        &(5 * XLM),
        &1,
        &(BASE_TS + 300),
        &uri_hash,
    );
    let quote = OgQuote {
        quote_hash: qh,
        merchant,
        amount: 5 * XLM,
        nonce: 1,
        expires_at_s: BASE_TS + 300,
        resource_uri_hash: uri_hash,
    };

    // Owner mocks auth instead of agent -> MUST panic.
    env.mock_auths(&[MockAuth {
        address: &owner,
        invoke: &MockAuthInvoke {
            contract: &vault_id,
            fn_name: "settle_x402",
            args: (&agent, &quote).into_val(&env),
            sub_invokes: &[],
        },
    }]);
    client.settle_x402(&agent, &quote);
}

#[test]
#[should_panic]
fn test_neg_auth_settle_x402_tampered_amount_panics() {
    let (env, vault_id, _token_id, _owner, agent, merchant, _stranger) = setup_no_mock_auths();
    let client = OrbitGateVaultClient::new(&env, &vault_id);

    let uri_hash = BytesN::from_array(&env, &[8_u8; 32]);
    let qh_signed = client.compute_quote_hash(
        &agent,
        &merchant,
        &(5 * XLM),
        &1,
        &(BASE_TS + 300),
        &uri_hash,
    );
    let signed_quote = OgQuote {
        quote_hash: qh_signed,
        merchant: merchant.clone(),
        amount: 5 * XLM,
        nonce: 1,
        expires_at_s: BASE_TS + 300,
        resource_uri_hash: uri_hash.clone(),
    };
    let qh_tampered = client.compute_quote_hash(
        &agent,
        &merchant,
        &(9 * XLM),
        &1,
        &(BASE_TS + 300),
        &uri_hash,
    );
    let tampered_quote = OgQuote {
        quote_hash: qh_tampered,
        merchant,
        amount: 9 * XLM,
        nonce: 1,
        expires_at_s: BASE_TS + 300,
        resource_uri_hash: uri_hash,
    };

    // Agent authorized 5 XLM quote; caller submits 9 XLM quote -> host rejects auth.
    env.mock_auths(&[MockAuth {
        address: &agent,
        invoke: &MockAuthInvoke {
            contract: &vault_id,
            fn_name: "settle_x402",
            args: (&agent, &signed_quote).into_val(&env),
            sub_invokes: &[],
        },
    }]);
    client.settle_x402(&agent, &tampered_quote);
}

#[test]
#[should_panic]
fn test_neg_auth_withdraw_unused_by_non_owner_panics() {
    let (env, vault_id, _token_id, _owner, _agent, _merchant, stranger) = setup_no_mock_auths();
    let client = OrbitGateVaultClient::new(&env, &vault_id);

    env.mock_auths(&[MockAuth {
        address: &stranger,
        invoke: &MockAuthInvoke {
            contract: &vault_id,
            fn_name: "withdraw_unused",
            args: (&stranger, 42_u64, 5 * XLM).into_val(&env),
            sub_invokes: &[],
        },
    }]);
    client.withdraw_unused(&stranger, &42, &(5 * XLM));
}

#[test]
#[should_panic]
fn test_neg_auth_attest_muxed_deposit_by_non_owner_panics() {
    let (env, vault_id, _token_id, _owner, _agent, _merchant, stranger) = setup_no_mock_auths();
    let client = OrbitGateVaultClient::new(&env, &vault_id);
    let tx_id = BytesN::from_array(&env, &[0x11_u8; 32]);
    let muxed = MuxedAddress::new(vault_id.clone(), 42);

    env.mock_auths(&[MockAuth {
        address: &stranger,
        invoke: &MockAuthInvoke {
            contract: &vault_id,
            fn_name: "attest_muxed_deposit",
            args: (&tx_id, 0_u32, &muxed, 5 * XLM).into_val(&env),
            sub_invokes: &[],
        },
    }]);
    client.attest_muxed_deposit(&tx_id, &0, &muxed, &(5 * XLM));
}

#[test]
#[should_panic]
fn test_neg_auth_deposit_wrong_sender_panics() {
    let (env, vault_id, _token_id, owner, _agent, _merchant, stranger) = setup_no_mock_auths();
    let client = OrbitGateVaultClient::new(&env, &vault_id);
    let muxed = MuxedAddress::new(vault_id.clone(), 42);

    // Owner authorizes instead of `stranger` (the `from` address) -> MUST panic.
    env.mock_auths(&[MockAuth {
        address: &owner,
        invoke: &MockAuthInvoke {
            contract: &vault_id,
            fn_name: "deposit",
            args: (&stranger, &muxed, 5 * XLM).into_val(&env),
            sub_invokes: &[],
        },
    }]);
    client.deposit(&stranger, &muxed, &(5 * XLM));
}

#[test]
#[should_panic]
fn test_neg_auth_rotate_owner_pq_missing_new_owner_auth_panics() {
    let env = Env::default();
    env.ledger().with_mut(|li| {
        li.timestamp = BASE_TS;
        li.sequence_number = 250;
    });
    let owner = Address::generate(&env);
    let new_owner = Address::generate(&env);
    let sac_admin = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(sac_admin);
    let token_id = sac.address();
    let vault_id = env.register(OrbitGateVault, ());
    let client = OrbitGateVaultClient::new(&env, &vault_id);

    let seed = Seed::from([0x77_u8; 32]);
    let pq_sk = SigningKey::<MlDsa65>::from_seed(&seed);
    let vk_bytes = pq_sk.verifying_key().encode();
    let mut pk_arr = [0_u8; 1952];
    pk_arr.copy_from_slice(vk_bytes.as_slice());
    let pq_pk = BytesN::from_array(&env, &pk_arr);

    env.mock_auths(&[MockAuth {
        address: &owner,
        invoke: &MockAuthInvoke {
            contract: &vault_id,
            fn_name: "init",
            args: (&owner, &token_id, Some(pq_pk.clone())).into_val(&env),
            sub_invokes: &[],
        },
    }]);
    client.init(&owner, &token_id, &Some(pq_pk));

    let exp = BASE_TS + 300;
    let payload = client.compute_pq_rotate_payload(&new_owner, &0, &exp);
    let sig = sign_ml_dsa_65(&env, &pq_sk, &payload, PQ_CONTEXT_ROTATE);

    // Valid ML-DSA-65 signature, but `new_owner` did not provide Soroban auth -> MUST panic.
    env.mock_auths(&[]);
    client.rotate_owner_pq(&new_owner, &exp, &sig);
}

#[test]
fn test_release_escrow_rejects_unauthorized_third_party() {
    let f = setup_fixture(true);
    let muxed_42 = MuxedAddress::new(f.vault_id.clone(), 42);
    f.client.deposit(&f.owner, &muxed_42, &(100 * XLM));
    setup_default_mandate(&f, 42);
    let q1 = make_quote(&f, &f.merchant, 8 * XLM, 1, BASE_TS + 300, 1);
    f.client.open_escrow_x402(&f.agent, &q1);

    assert_eq!(
        f.client
            .try_release_escrow(&f.stranger, &q1.quote_hash)
            .unwrap_err()
            .unwrap(),
        OgError::Unauthorized
    );
}

#[test]
fn test_end_to_end_t01_to_t07_conservation_parity() {
    let f = setup_fixture(true);
    let muxed_42 = MuxedAddress::new(f.vault_id.clone(), 42);

    // T02: 500 XLM active deposit.
    f.client.deposit(&f.owner, &muxed_42, &(500 * XLM));
    // T03: mandate setup.
    setup_default_mandate(&f, 42);
    // T04: 5 XLM direct settle.
    let q1 = make_quote(&f, &f.merchant, 5 * XLM, 1, BASE_TS + 300, 1);
    f.client.settle_x402(&f.agent, &q1);
    // T06: 8 XLM escrow open -> release + 10 XLM withdraw_unused -> 477 XLM remaining.
    let q3 = make_quote(&f, &f.merchant, 8 * XLM, 3, BASE_TS + 300, 3);
    f.client.open_escrow_x402(&f.agent, &q3);
    f.client.release_escrow(&f.agent, &q3.quote_hash);
    let final_bal = f.client.withdraw_unused(&f.owner, &42, &(10 * XLM));

    assert_eq!(final_bal, 477 * XLM);
    assert_eq!(f.token.balance(&f.merchant), 13 * XLM);
    let snap = f.client.get_conservation();
    assert!(snap.accounting_balanced);
    assert!(snap.solvent);
    assert_eq!(snap.sac_balance, 477 * XLM);
    assert_eq!(snap.tracked_liabilities, 477 * XLM);
    assert_eq!(snap.unattributed_surplus, 0);
}
