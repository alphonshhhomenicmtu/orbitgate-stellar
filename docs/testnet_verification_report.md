# OrbitGate Protocol-30 Testnet Verification Report

- **Network:** Stellar Testnet (`Test SDF Network ; September 2015`, Protocol `30`)
- **Verified UTC Window:** `2026-12-14T16:15:38Z` to `2026-12-14T16:21:48Z` (Ledgers `6248257` through `6248330`)
- **Machine-Readable Receipt:** [`docs/testnet_deployment.json`](./testnet_deployment.json)

## 1. Deployed Artifacts & Public Accounts

| Role / Artifact | Public Identifier | Explorer Link |
| :--- | :--- | :--- |
| **Vault Contract (`orbitgate_vault`)** | `CCE2P4O4ZZGY46ANW4RHT3L7HLWGONQY55DRAZT4JTLUNRGU5FLJPF2B` | [Contract](https://stellar.expert/explorer/testnet/contract/CCE2P4O4ZZGY46ANW4RHT3L7HLWGONQY55DRAZT4JTLUNRGU5FLJPF2B) / [Storage](https://stellar.expert/explorer/testnet/contract/CCE2P4O4ZZGY46ANW4RHT3L7HLWGONQY55DRAZT4JTLUNRGU5FLJPF2B/storage) |
| **Native XLM SAC** | `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC` | [XLM SAC](https://stellar.expert/explorer/testnet/contract/CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC) |
| **CAP-84 Tenant #42 (`W...`)** | `WCE2P4O4ZZGY46ANW4RHT3L7HLWGONQY55DRAZT4JTLUNRGU5FLJOAAAAAAAAAAAFJBCI` | Derived from `CCE2P4O4...` + `id=42` |
| **WASM Hash / Size** | `0ba4b22bb47bb890d6c6d5fe61a6c59d805292dc23c20eb6251f3ac984c9f0dc` | `32,914` bytes optimized (`<= 65,536` B) |
| **FIPS 204 ML-DSA-65 Root Key** | SHA-256 `15a32c50389435f288683ac7f1b289243ce546bb4f75164389f229e7e26d8d25` | `1,952` bytes pinned in Persistent storage |
| **`og_owner` (Initial Owner)** | `GDR3NJA4ISRI3KJYL7HTXEWFVLTHEE3ZCSCDPVGN5NVRTEWN2ACWY374` | [Account](https://stellar.expert/explorer/testnet/account/GDR3NJA4ISRI3KJYL7HTXEWFVLTHEE3ZCSCDPVGN5NVRTEWN2ACWY374) |
| **`og_agent` (x402 Buyer Agent)** | `GBVP5V2RFMPXKZR7RIHDSU2NBUZPGYH4P3A2DQVZ74WWDTGIR2UXAQGA` | [Account](https://stellar.expert/explorer/testnet/account/GBVP5V2RFMPXKZR7RIHDSU2NBUZPGYH4P3A2DQVZ74WWDTGIR2UXAQGA) |
| **`og_merchant` (API Provider)** | `GABR5I7JVQRKEQLEHZ75LUYDVSVQIH6XTZEIJLDTY22NHZBG7FLUZ2JK` | [Account](https://stellar.expert/explorer/testnet/account/GABR5I7JVQRKEQLEHZ75LUYDVSVQIH6XTZEIJLDTY22NHZBG7FLUZ2JK) |
| **`og_facilitator` (PQ-Rotated Owner)** | `GD6XKFZ2DYIL7R6S54PPHTBXPJAVAMGWAC2GDAD5A5RMG45LQU6EOXUM` | [Account](https://stellar.expert/explorer/testnet/account/GD6XKFZ2DYIL7R6S54PPHTBXPJAVAMGWAC2GDAD5A5RMG45LQU6EOXUM) |

## 2. Live Finalized Testnet Transactions (14/14 Horizon Verified)

| Step | Action | Ledger | Transaction Hash (Stellar Expert / Horizon) |
| :--- | :--- | ---: | :--- |
| **Upload** | Upload `orbitgate_vault.wasm` (`32,914` B) | `6248257` | [`b9e6fae6...fdfb257`](https://stellar.expert/explorer/testnet/tx/b9e6fae6f1f3ac3841bf7252b289121d00d286408f06da3c1822bfb00fdfb257) |
| **Deploy** | Instantiate `CCE2P4O4...FLJPF2B` | `6248276` | [`4547826f...83e2728`](https://stellar.expert/explorer/testnet/tx/4547826fb98fc3f7498eeff8e4a09f9a2ebd93ec10536eff95615145d83e2728) |
| **T01** | `init` with pinned 1,952 B ML-DSA-65 root key | `6248287` | [`5e58e687...3d33206`](https://stellar.expert/explorer/testnet/tx/5e58e687724395895a5f157a375a6c6ffca4889ee6aeab7d461a8f6c33d33206) |
| **T02A** | Active CAP-84 `deposit` (`490 XLM` to `W...` `tenant_id=42`) | `6248291` | [`0b2ba40b...b3a4079`](https://stellar.expert/explorer/testnet/tx/0b2ba40b0a1a195e253999f064a17a1ab8eb91e352d0b8528fada392db3a4079) |
| **T02B-1** | Passive SAC `transfer` (`10 XLM` directly to `W...`) | `6248294` | [`47b9a5ec...9dc969`](https://stellar.expert/explorer/testnet/tx/47b9a5ec1110279ce49ec866dd44dfbce7dadcf5a171eae2749f8d71739dc969) |
| **T02B-2** | `attest_muxed_deposit` (`(tx_id, 0)` + surplus check -> `500 XLM`) | `6248297` | [`b515ae2a...832a591`](https://stellar.expert/explorer/testnet/tx/b515ae2a0335a65b01612f9cd3e9ec0dc3e51ac58cbd656896f144769832a591) |
| **T03A** | Owner `upsert_mandate` (`10 / 25 / 100 XLM`, `60s`, `[og_merchant]`) | `6248299` | [`dcea026b...5c6554d`](https://stellar.expert/explorer/testnet/tx/dcea026b6ac1d94f172a036149830b28422d3baed1a0e978acef811235c6554d) |
| **T03B** | CAP-87 `authorize_mandate_pq` (live on-chain `ml_dsa_65_verify`, `pq_mandate_nonce: 0->1`) | `6248302` | [`04a96b39...9c3dcd8`](https://stellar.expert/explorer/testnet/tx/04a96b39e128a2f56c56b75589646525843bd86bfe0880fc98ebadadc9c3dcd8) |
| **T04** | `settle_x402` (`5 XLM`, `nonce=1`, `OgSettleEvent` + `Receipt`) | `6248305` | [`11ab0dc6...747cf27`](https://stellar.expert/explorer/testnet/tx/11ab0dc678b38d3c3ec7710732a38ebf5e741975659f40cc5f67d670b747cf27) |
| **T06A** | `open_escrow_x402` (`8 XLM`, `nonce=3`, deadline `D = now + 180s`) | `6248313` | [`1c9b899f...92d932b`](https://stellar.expert/explorer/testnet/tx/1c9b899f1f690160efbffc61b0a2fdc42e387d42e4131281f1b74bcd492d932b) |
| **T06B** | `release_escrow` (single-shot `< D` release to `og_merchant`) | `6248315` | [`2f8890ee...908bdb3`](https://stellar.expert/explorer/testnet/tx/2f8890eefbb0761faff5f149f170aa83473928b4939d7e53fac29313c908bdb3) |
| **T06C** | `withdraw_unused` (`10 XLM` -> final tenant balance `477 XLM`) | `6248318` | [`15faeb99...4fb276e`](https://stellar.expert/explorer/testnet/tx/15faeb9937a25a7ae347b099dd6272e373bb1c9ca37b5342b401a534c4fb276e) |
| **T07A** | `revoke_mandate(og_agent)` (`OgRevokeEvent`) | `6248320` | [`5d2f3d1e...df15087`](https://stellar.expert/explorer/testnet/tx/5d2f3d1e22ce8d4eb8df429ed0cd92a1323b4bdc0cd19c5f40e8d037adf15087) |
| **T07B** | CAP-87 `rotate_owner_pq` (live `ml_dsa_65_verify` `og_owner -> og_facilitator`, `rotation_nonce: 0->1`) | `6248323` | [`933bbbf1...d06f5fe`](https://stellar.expert/explorer/testnet/tx/933bbbf1763c7dda2b7c10b63fb75dca58531578c9aecf03a7ddff85cd06f5fe) |

## 3. Negative Proofs (`T05` & Post-Revoke `T07`)

All 4 negative simulations failed deterministically against the live Testnet contract with `TenantBal(42)` strictly unchanged at `495 XLM` (`4,950,000,000` stroops):

- **`T05A` (1-bit ML-DSA-65 signature flip):** `HostError: Error(Crypto, InvalidInput)`
- **`T05B` (Replay `nonce=1`):** `HostError: Error(Contract, #1007)` (`NonceReplayed`)
- **`T05C` (Over-cap `15 XLM > 10 XLM`):** `HostError: Error(Contract, #1009)` (`PerCallCapExceeded`)
- **`T07` (Post-revoke settlement probe):** `HostError: Error(Contract, #1004)` (`MandateRevoked`)

## 4. Final On-Chain Conservation & Event Parity (`T08`)

- **Conservation Equality:** `total_deposited (500 XLM) == total_tenant_balance (477 XLM) + total_escrowed (0 XLM) + total_settled (13 XLM) + total_withdrawn (10 XLM)` -> **`accounting_balanced: true`, `0` stroop drift**.
- **SAC Solvency:** `SAC.balance(vault) == 4,770,000,000 stroops == tracked_liabilities` -> **`solvent: true`, `unattributed_surplus: 0`**.
- **Soroban RPC `getEvents`:** `11` structured `#[contractevent]` entries observed across all 11 state-mutating vault calls (`OgInitEvent`, `OgDepositEvent` x2, `OgMandateEvent` x2, `OgSettleEvent`, `OgEscrowEvent` x2, `OgWithdrawEvent`, `OgRevokeEvent`, `OgOwnerRotatedEvent`).
- **Horizon REST Parity:** All `14/14` transactions return `"successful": true` on `https://horizon-testnet.stellar.org/transactions/<tx_hash>`.
