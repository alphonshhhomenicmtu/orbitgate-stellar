# OrbitGate - Policy-Governed x402 Machine Treasury on Stellar Protocol 30

OrbitGate (`orbitgate_vault`) is a Soroban Protocol 30 smart-contract vault (`soroban-sdk = "30.0.0"`, `wasm32v1-none`) that replaces raw hot-wallet keys for autonomous HTTP 402 (x402) AI agents with on-chain spending caps, CAP-84 muxed tenant isolation, CAP-87 post-quantum ML-DSA-65 authorization, and CAP-88 whole-second timelock safety.

Initialized post-open at `2026-12-14T16:00:58Z` (live Stellar Testnet ledger `seq=6248081`, commit `cba9fed`) for DoraHacks #2507 Stellar Hacks: Full Orbit.

## Live Stellar Protocol-30 Testnet Deployment

| Artifact | Live Testnet Value | Explorer / Proof |
| :--- | :--- | :--- |
| **Vault Contract (`orbitgate_vault`)** | `CCE2P4O4ZZGY46ANW4RHT3L7HLWGONQY55DRAZT4JTLUNRGU5FLJPF2B` | [Stellar Expert](https://stellar.expert/explorer/testnet/contract/CCE2P4O4ZZGY46ANW4RHT3L7HLWGONQY55DRAZT4JTLUNRGU5FLJPF2B) / [Storage](https://stellar.expert/explorer/testnet/contract/CCE2P4O4ZZGY46ANW4RHT3L7HLWGONQY55DRAZT4JTLUNRGU5FLJPF2B/storage) |
| **Native XLM SAC** | `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC` | [Stellar Expert](https://stellar.expert/explorer/testnet/contract/CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC) |
| **CAP-84 Tenant #42 (`W...`)** | `WCE2P4O4ZZGY46ANW4RHT3L7HLWGONQY55DRAZT4JTLUNRGU5FLJOAAAAAAAAAAAFJBCI` | Active `490 XLM` + Passive Attested `10 XLM` |
| **Optimized WASM** | `32,914` bytes (`<= 65,536` B ceiling) | SHA-256 `0ba4b22bb47bb890d6c6d5fe61a6c59d805292dc23c20eb6251f3ac984c9f0dc` |
| **Live Finalized Proofs** | `14/14` Horizon `successful: true`, `11` RPC events | [`docs/testnet_deployment.json`](./docs/testnet_deployment.json) |
| **Conservation State** | `500 = 477 + 0 + 13 + 10 XLM` (`0` stroop drift) | [`docs/testnet_verification_report.md`](./docs/testnet_verification_report.md) |

Key Horizon-verified Testnet transactions:
- **WASM Upload (`ledger 6248257`):** [`b9e6fae6...fdfb257`](https://stellar.expert/explorer/testnet/tx/b9e6fae6f1f3ac3841bf7252b289121d00d286408f06da3c1822bfb00fdfb257)
- **Deploy Instance (`ledger 6248276`):** [`4547826f...83e2728`](https://stellar.expert/explorer/testnet/tx/4547826fb98fc3f7498eeff8e4a09f9a2ebd93ec10536eff95615145d83e2728)
- **T01 Init with 1,952 B FIPS 204 ML-DSA-65 Key (`ledger 6248287`):** [`5e58e687...3d33206`](https://stellar.expert/explorer/testnet/tx/5e58e687724395895a5f157a375a6c6ffca4889ee6aeab7d461a8f6c33d33206)
- **T02A CAP-84 Active Muxed Deposit (`ledger 6248291`):** [`0b2ba40b...b3a4079`](https://stellar.expert/explorer/testnet/tx/0b2ba40b0a1a195e253999f064a17a1ab8eb91e352d0b8528fada392db3a4079)
- **T02B CAP-84 Passive Attestation (`ledger 6248297`):** [`b515ae2a...832a591`](https://stellar.expert/explorer/testnet/tx/b515ae2a0335a65b01612f9cd3e9ec0dc3e51ac58cbd656896f144769832a591)
- **T03B CAP-87 ML-DSA-65 Mandate Auth (`ledger 6248302`):** [`04a96b39...9c3dcd8`](https://stellar.expert/explorer/testnet/tx/04a96b39e128a2f56c56b75589646525843bd86bfe0880fc98ebadadc9c3dcd8)
- **T04 x402 Settlement (`5 XLM`, `ledger 6248305`):** [`11ab0dc6...747cf27`](https://stellar.expert/explorer/testnet/tx/11ab0dc678b38d3c3ec7710732a38ebf5e741975659f40cc5f67d670b747cf27) ([Horizon JSON](https://horizon-testnet.stellar.org/transactions/11ab0dc678b38d3c3ec7710732a38ebf5e741975659f40cc5f67d670b747cf27))
- **T06B Escrow Release (`8 XLM`, `ledger 6248315`):** [`2f8890ee...908bdb3`](https://stellar.expert/explorer/testnet/tx/2f8890eefbb0761faff5f149f170aa83473928b4939d7e53fac29313c908bdb3)
- **T07B CAP-87 ML-DSA-65 Owner Rotation (`ledger 6248323`):** [`933bbbf1...d06f5fe`](https://stellar.expert/explorer/testnet/tx/933bbbf1763c7dda2b7c10b63fb75dca58531578c9aecf03a7ddff85cd06f5fe)

## Verify Locally in 3 Commands

```bash
cargo test --workspace --locked
cargo clippy --workspace --all-targets -- -D warnings
stellar contract build --package orbitgate_vault --optimize
```

To run the full verification suite (including `contractimport!` compiled-WASM CPU/memory budget measurement and `gitleaks`):

```bash
./scripts/verify_all.sh
```

## Protocol-30 Architecture & Security Invariants

1. **CAP-84 Muxed Decomposition & Storage Safety (`deposit`, `attest_muxed_deposit`):**
   - Decomposes every `MuxedAddress` via `to_muxed.address()` before verifying it equals `env.current_contract_address()` (`OgError::InvalidDepositTarget = 1020`).
   - Never stores `MuxedAddress` in any `OgDataKey` variant; tenant balances are keyed by primitive `u64` (`to_muxed.id().unwrap_or(0)`).
   - Passive direct `W...` SAC transfers are credited through `attest_muxed_deposit`, which deduplicates `(tx_id, ev_idx)` in Persistent storage (`1024`) and requires `amount <= unattributed_surplus` against live `SAC.balance(&contract_id)` (`1025`).
2. **CAP-87 FIPS 204 ML-DSA-65 Post-Quantum Authorization (`authorize_mandate_pq`, `rotate_owner_pq`):**
   - Stores the pinned `1,952`-byte verifying key in its own Persistent storage key (`OgDataKey::PqRootKey`) so Instance `Config` stays compact.
   - Enforces hardcoded domain contexts (`ORBITGATE_P30_MLDSA65_ROTATE_V1`, `ORBITGATE_P30_MLDSA65_MANDATE_V1`, strictly `<= 255` bytes), reconstructs canonical payloads on-chain bound to `network_id`, contract address, monotonic nonces (`rotation_nonce`, `pq_mandate_nonce`), and whole-second expiry, and verifies via `env.crypto().ml_dsa_65_verify`.
   - Outer Stellar transaction envelopes remain Ed25519; ML-DSA-65 protects vault-level mandate delegation and ownership recovery.
3. **CAP-88 Whole-Second Timelock Safety (`settle_x402`, `open_escrow_x402`, `release_escrow`, `refund_escrow`):**
   - Strictly `dt == 0` safe: consecutive ledgers can share the exact same whole-second `env.ledger().timestamp()`. The contract never divides by `dt` and never assumes `timestamp(L+1) > timestamp(L)`.
   - Single-shot escrows strictly partition deadline `D`: `release_escrow` requires `timestamp < D` (`1017` at `>= D`), and `refund_escrow` requires `timestamp >= D` (`1016` at `< D`), eliminating overlap or gap at `timestamp == D`.
4. **Dual TTL Extension, Persistent Replay Locks, Checked Math & Strict CEI:**
   - All balances, mandates, escrows, receipts, nonces, attestation records, and PQ keys live in Persistent storage (zero `Temporary` storage where expiry could reopen replay).
   - Every write path extends BOTH `instance().extend_ttl()` (keeping WASM bytecode live) and `persistent().extend_ttl()`.
   - Strict Checks-Effects-Interactions before every `TokenClient::transfer`, `overflow-checks = true` in release builds, zero `unwrap()`/`expect()`/`panic!()` and zero raw `as` integer casts in release contract code.
   - Structured `#[contractevent]` logs: `OgInitEvent`, `OgVaultPausedEvent`, `OgDepositEvent`, `OgMandateEvent`, `OgSettleEvent`, `OgEscrowEvent`, `OgRevokeEvent`, `OgOwnerRotatedEvent`, `OgWithdrawEvent`.

## Measured Compiled-WASM Resource Budgets (`contractimport!`)

Measured directly against `target/wasm32v1-none/release/orbitgate_vault.wasm` (`32,914` bytes):

| Entrypoint | WASM CPU Instructions | % of 100M Cap | WASM Memory (Bytes) |
| :--- | ---: | ---: | ---: |
| `init` (with 1,952 B PQ key) | `686,675` | `0.69%` | `1,415,654` |
| `deposit` (CAP-84 `W...`) | `992,741` | `0.99%` | `1,501,771` |
| `settle_x402` | `1,463,777` | `1.46%` | `1,608,191` |
| `rotate_owner_pq` (CAP-87 `ml_dsa_65_verify`) | `3,338,454` | `3.34%` | `1,478,039` |
| `authorize_mandate_pq` (CAP-87 `ml_dsa_65_verify`) | `3,510,957` | `3.51%` | `1,512,766` |

## Repository Layout

- `contracts/orbitgate_vault/`: Soroban Protocol-30 vault (`errors.rs`, `types.rs`, `events.rs`, `storage.rs`, `lib.rs`, `test.rs`, `tests/wasm_budget.rs`)
- `scripts/og_helper/`: Pure-Rust helper CLI for CAP-84 `W...` strkey encoding and ephemeral FIPS 204 ML-DSA-65 signing
- `scripts/testnet_deploy_and_prove.py`: Automated live Testnet deploy + `T01-T08` proof & Horizon/RPC parity runner
- `scripts/verify_all.sh`: One-shot reproducible format, clippy, test, WASM build, budget, and secret-scan script
- `docs/testnet_deployment.json`: Machine-readable live Testnet deployment and `T01-T08` proof receipt
- `docs/testnet_verification_report.md`: Human-readable Testnet verification ledger
- `docs/contract_interface.rs`: Exported Soroban contract interface spec (`stellar contract info interface`)
- `web/`: Frontend inspector application

## Current Gaps Before Mainnet

1. **Unaudited Protocol-30 Contract Code:** Requires independent third-party smart-contract security audit and differential fuzzing before holding mainnet funds.
2. **Software-Managed Keys:** Testnet roles and ML-DSA-65 root signing use local software keys/CLI rather than HSM or hardware-backed multisig custody.
3. **Off-Chain CAP-84 `W...` Indexer:** Passive direct `W...` SAC transfers rely on an off-chain watcher submitting `(tx_id, ev_idx)` proofs to `attest_muxed_deposit`.
4. **Automated TTL Rent & Archival Keepers:** Production deployments require background keepers calling `extend_ttl` and `RestoreFootprint` plus dedicated redundant RPC nodes.
