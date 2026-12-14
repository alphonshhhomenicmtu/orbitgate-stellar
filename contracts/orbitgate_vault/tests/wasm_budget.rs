#![cfg(feature = "wasm-budget")]
#![allow(clippy::too_many_arguments)]

use ml_dsa::{Keypair, MlDsa65, Seed, SigningKey};
use soroban_sdk::{
    testutils::{Address as _, Ledger, MuxedAddress as _},
    token::StellarAssetClient,
    vec, Address, Bytes, BytesN, Env, MuxedAddress,
};

soroban_sdk::contractimport!(file = "../../target/wasm32v1-none/release/orbitgate_vault.wasm");

const XLM: i128 = 10_000_000;
const BASE_TS: u64 = 1_765_728_000;
const PQ_CONTEXT_ROTATE: &[u8] = b"ORBITGATE_P30_MLDSA65_ROTATE_V1";
const PQ_CONTEXT_MANDATE: &[u8] = b"ORBITGATE_P30_MLDSA65_MANDATE_V1";

fn sign_ml_dsa_65(
    env: &Env,
    sk: &SigningKey<MlDsa65>,
    payload: &Bytes,
    ctx: &[u8],
) -> BytesN<3309> {
    let mut msg = std::vec![0_u8; payload.len() as usize];
    payload.copy_into_slice(&mut msg);
    let sig = sk
        .expanded_key()
        .sign_deterministic(&msg, ctx)
        .expect("ml-dsa-65 signing failed");
    let enc = sig.encode();
    let mut arr = [0_u8; 3309];
    arr.copy_from_slice(enc.as_slice());
    BytesN::from_array(env, &arr)
}

#[test]
fn test_wasm_budget_full_lifecycle_and_ml_dsa_65() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|li| {
        li.timestamp = BASE_TS;
        li.sequence_number = 500;
    });

    let owner = Address::generate(&env);
    let new_owner = Address::generate(&env);
    let agent = Address::generate(&env);
    let merchant = Address::generate(&env);
    let sac_admin = Address::generate(&env);

    let sac = env.register_stellar_asset_contract_v2(sac_admin);
    let token_id = sac.address();
    StellarAssetClient::new(&env, &token_id).mint(&owner, &(1_000 * XLM));

    let vault_id = env.register(WASM, ());
    let client = Client::new(&env, &vault_id);

    let seed = Seed::from([0x24_u8; 32]);
    let sk = SigningKey::<MlDsa65>::from_seed(&seed);
    let vk_enc = sk.verifying_key().encode();
    let mut pk_arr = [0_u8; 1952];
    pk_arr.copy_from_slice(vk_enc.as_slice());
    let pq_pk = BytesN::from_array(&env, &pk_arr);

    // Measure WASM budget on init
    env.cost_estimate().budget().reset_default();
    client.init(&owner, &token_id, &Some(pq_pk));
    let init_cpu = env.cost_estimate().budget().cpu_instruction_cost();
    let init_mem = env.cost_estimate().budget().memory_bytes_cost();

    // Measure WASM budget on CAP-84 deposit
    let muxed_42 = MuxedAddress::new(vault_id.clone(), 42);
    env.cost_estimate().budget().reset_default();
    client.deposit(&owner, &muxed_42, &(500 * XLM));
    let dep_cpu = env.cost_estimate().budget().cpu_instruction_cost();
    let dep_mem = env.cost_estimate().budget().memory_bytes_cost();

    // Measure WASM budget on CAP-87 authorize_mandate_pq (ml_dsa_65_verify)
    let allowed = vec![&env, merchant.clone()];
    let exp = BASE_TS + 600;
    let mand_payload = client.compute_pq_mandate_payload(
        &agent,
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
    let mand_sig = sign_ml_dsa_65(&env, &sk, &mand_payload, PQ_CONTEXT_MANDATE);
    env.cost_estimate().budget().reset_default();
    client.authorize_mandate_pq(
        &agent,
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
    let pq_mand_cpu = env.cost_estimate().budget().cpu_instruction_cost();
    let pq_mand_mem = env.cost_estimate().budget().memory_bytes_cost();

    // Measure WASM budget on settle_x402
    let uri_hash = BytesN::from_array(&env, &[0x55_u8; 32]);
    let qh = client.compute_quote_hash(&agent, &merchant, &(5 * XLM), &1, &exp, &uri_hash);
    let quote = OgQuote {
        quote_hash: qh,
        merchant: merchant.clone(),
        amount: 5 * XLM,
        nonce: 1,
        expires_at_s: exp,
        resource_uri_hash: uri_hash,
    };
    env.cost_estimate().budget().reset_default();
    client.settle_x402(&agent, &quote);
    let settle_cpu = env.cost_estimate().budget().cpu_instruction_cost();
    let settle_mem = env.cost_estimate().budget().memory_bytes_cost();

    // Measure WASM budget on CAP-87 rotate_owner_pq (ml_dsa_65_verify)
    let rot_payload = client.compute_pq_rotate_payload(&new_owner, &0, &exp);
    let rot_sig = sign_ml_dsa_65(&env, &sk, &rot_payload, PQ_CONTEXT_ROTATE);
    env.cost_estimate().budget().reset_default();
    client.rotate_owner_pq(&new_owner, &exp, &rot_sig);
    let pq_rot_cpu = env.cost_estimate().budget().cpu_instruction_cost();
    let pq_rot_mem = env.cost_estimate().budget().memory_bytes_cost();

    std::println!(
        "WASM_BUDGET init=(cpu={}, mem={}) deposit=(cpu={}, mem={}) pq_mandate=(cpu={}, mem={}) settle_x402=(cpu={}, mem={}) pq_rotate=(cpu={}, mem={})",
        init_cpu, init_mem, dep_cpu, dep_mem, pq_mand_cpu, pq_mand_mem, settle_cpu, settle_mem, pq_rot_cpu, pq_rot_mem
    );

    // Every entrypoint must sit comfortably inside Soroban's 100M CPU / 40 MiB tx limits.
    for (name, cpu, mem) in [
        ("init", init_cpu, init_mem),
        ("deposit", dep_cpu, dep_mem),
        ("authorize_mandate_pq", pq_mand_cpu, pq_mand_mem),
        ("settle_x402", settle_cpu, settle_mem),
        ("rotate_owner_pq", pq_rot_cpu, pq_rot_mem),
    ] {
        assert!(cpu < 50_000_000, "{name} CPU too high: {cpu}");
        assert!(mem < 20_000_000, "{name} MEM too high: {mem}");
    }

    let snap = client.get_conservation();
    assert!(snap.accounting_balanced);
    assert!(snap.solvent);
    assert_eq!(snap.sac_balance, 495 * XLM);
}
