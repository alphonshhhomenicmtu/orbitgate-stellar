import { useCallback, useEffect, useMemo, useState } from "react";
import { Address, StrKey, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import {
  TESTNET_NETWORK_PASSPHRASE,
  horizonTxUrl,
  parseUrlOverrides,
  resolveRuntimeConfig,
  stellarExpertAccountUrl,
  stellarExpertContractUrl,
  stellarExpertTxUrl,
  stellarLabContractUrl,
  type OrbitGateRuntimeConfig,
} from "./config/testnet";
import { formatXlm, parseXlmToStroops } from "./lib/conservation";
import {
  connectFreighterWallet,
  probeFreighterSession,
  type FreighterWalletState,
} from "./lib/freighter";
import {
  computeCanonicalQuoteHash,
  hexToBytes,
  truncateMiddle,
} from "./lib/protocol30";
import {
  buildOgQuoteScVal,
  fetchHorizonHealth,
  fetchLiveVaultSnapshot,
  runNegativeGuardrailProbe,
  simulateContractInvocation,
  submitContractInvocationWithFreighter,
  type GuardrailProbeKind,
  type GuardrailProbeResult,
  type LiveVaultSnapshot,
  type SimulationOutcome,
  type SubmitActionOutcome,
} from "./lib/sorobanClient";
import type { TxPollPhase } from "./lib/txPoller";

type ConsoleTab = "x402" | "guardrails" | "escrow";

const MAINNET_GAPS = [
  {
    title: "1. Unaudited Protocol 30 Contract Code",
    detail:
      "OrbitGate is a Testnet hackathon implementation targeting Soroban Protocol 30 (CAP-84, CAP-87, CAP-88). An independent smart-contract security audit and formal property verification are required before Mainnet capital.",
  },
  {
    title: "2. Software Keys and Off-Chain ML-DSA-65 Signing",
    detail:
      "Testnet owner and agent accounts use software keys, and FIPS 204 ML-DSA-65 signatures (3,309 bytes) are produced off-chain via CLI or HSM tooling. Outer Stellar transaction envelopes remain Ed25519 via Freighter.",
  },
  {
    title: "3. Off-Chain CAP-84 W... Passive Deposit Indexer",
    detail:
      "Active vault deposit() attributions settle atomically on-chain, whereas direct third-party SAC transfers to W... rely on an off-chain indexer calling attest_muxed_deposit(tx_id, ev_idx, ...) bounded by unattributed SAC surplus.",
  },
  {
    title: "4. Automated Soroban TTL Rent Keeper",
    detail:
      "Every contract write extends Instance and mutated Persistent entries, but long-idle tenant balances, mandates, and the pinned PqRootKey require an automated rent keeper to prevent archival.",
  },
];

export function App() {
  const initialUrlOverrides = useMemo(
    () => parseUrlOverrides(typeof window !== "undefined" ? window.location.search : ""),
    []
  );
  const initialConfig = useMemo(
    () => resolveRuntimeConfig(initialUrlOverrides),
    [initialUrlOverrides]
  );

  const [contractInput, setContractInput] = useState(initialConfig.contractId);
  const [tenantInput, setTenantInput] = useState(initialConfig.defaultTenantId.toString());
  const [agentInput, setAgentInput] = useState(initialConfig.defaultAgentAddress);
  const [escrowHashInput, setEscrowHashInput] = useState(initialConfig.defaultEscrowQuoteHash);
  const [activeConfig, setActiveConfig] = useState<OrbitGateRuntimeConfig>(initialConfig);

  const [snapshot, setSnapshot] = useState<LiveVaultSnapshot | null>(null);
  const [loadingSnapshot, setLoadingSnapshot] = useState(false);

  const [wallet, setWallet] = useState<FreighterWalletState>({
    status: "idle",
    address: null,
    network: null,
    networkPassphrase: null,
    message: null,
  });
  const [connectingWallet, setConnectingWallet] = useState(false);

  const [activeTab, setActiveTab] = useState<ConsoleTab>("x402");
  const [copiedMuxed, setCopiedMuxed] = useState(false);

  // x402 settlement / escrow form (strictly in left 2/3 column)
  const [quoteActionMode, setQuoteActionMode] = useState<"settle_x402" | "open_escrow_x402">(
    "settle_x402"
  );
  const [formAgent, setFormAgent] = useState(initialConfig.defaultAgentAddress);
  const [formMerchant, setFormMerchant] = useState(initialConfig.defaultMerchantAddress);
  const [formAmountXlm, setFormAmountXlm] = useState("2.0");
  const [formNonce, setFormNonce] = useState("101");
  const [formTtlSec, setFormTtlSec] = useState("300");
  const [formResourceUri, setFormResourceUri] = useState(
    "https://api.orbitgate.demo/v1/inference?tier=pro"
  );
  const [previewQuoteHash, setPreviewQuoteHash] = useState<string>("");
  const [actionBusy, setActionBusy] = useState(false);
  const [liveStatusLine, setLiveStatusLine] = useState<string | null>(null);
  const [livePollPhase, setLivePollPhase] = useState<TxPollPhase | null>(null);
  const [simOutcome, setSimOutcome] = useState<SimulationOutcome | null>(null);
  const [submitOutcome, setSubmitOutcome] = useState<SubmitActionOutcome | null>(null);

  // Guardrail probes
  const [probeBusy, setProbeBusy] = useState<GuardrailProbeKind | null>(null);
  const [probeResults, setProbeResults] = useState<
    Partial<Record<GuardrailProbeKind, GuardrailProbeResult>>
  >({});

  // Escrow inspector action form
  const [escrowReasonCode, setEscrowReasonCode] = useState("408");
  const [escrowSimOutcome, setEscrowSimOutcome] = useState<SimulationOutcome | null>(null);
  const [escrowSubmitOutcome, setEscrowSubmitOutcome] = useState<SubmitActionOutcome | null>(null);
  const [escrowBusy, setEscrowBusy] = useState(false);

  const refreshLiveState = useCallback(
    async (cfg: OrbitGateRuntimeConfig, tenantStr: string, agentStr: string, escrowHex: string) => {
      setLoadingSnapshot(true);
      try {
        const tenantId = /^\d+$/.test(tenantStr.trim()) ? BigInt(tenantStr.trim()) : 42n;
        const next = await fetchLiveVaultSnapshot(cfg, {
          tenantId,
          agentAddress: agentStr.trim(),
          escrowQuoteHash: escrowHex.trim(),
        });
        setSnapshot(next);
        if (!next.horizon.reachable && next.horizon.error === "syncing...") {
          void fetchHorizonHealth(cfg.horizonUrl).then((resolvedHorizon) => {
            setSnapshot((prev) => (prev ? { ...prev, horizon: resolvedHorizon } : prev));
          });
        }
      } finally {
        setLoadingSnapshot(false);
      }
    },
    []
  );

  // Zero-login automatic Testnet readback on initial load (< 3s)
  useEffect(() => {
    void refreshLiveState(activeConfig, tenantInput, agentInput, escrowHashInput);
    void probeFreighterSession().then((state) => {
      if (state.status !== "idle") {
        setWallet(state);
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Recompute canonical SHA-256 quote_hash preview whenever form inputs change
  useEffect(() => {
    let cancelled = false;
    async function computePreview() {
      const stroops = parseXlmToStroops(formAmountXlm);
      const validContract = StrKey.isValidContract(activeConfig.contractId);
      const validAgent =
        StrKey.isValidEd25519PublicKey(formAgent.trim()) ||
        StrKey.isValidContract(formAgent.trim());
      const validMerchant =
        StrKey.isValidEd25519PublicKey(formMerchant.trim()) ||
        StrKey.isValidContract(formMerchant.trim());
      if (
        !validContract ||
        !validAgent ||
        !validMerchant ||
        !stroops ||
        !/^\d+$/.test(formNonce.trim()) ||
        !/^\d+$/.test(formTtlSec.trim())
      ) {
        if (!cancelled) setPreviewQuoteHash("");
        return;
      }
      const baseSec =
        snapshot?.cap88Timing?.closeTimeSec ?? BigInt(Math.floor(Date.now() / 1000));
      const expiresAtSec = baseSec + BigInt(formTtlSec.trim());
      try {
        const computed = await computeCanonicalQuoteHash({
          networkPassphrase: activeConfig.networkPassphrase,
          contractId: activeConfig.contractId,
          agentAddress: formAgent.trim(),
          merchantAddress: formMerchant.trim(),
          amountStroops: stroops,
          nonce: BigInt(formNonce.trim()),
          expiresAtSec,
          resourceUri: formResourceUri.trim() || "https://api.orbitgate.demo/v1/inference",
        });
        if (!cancelled) {
          setPreviewQuoteHash(computed.quoteHashHex);
        }
      } catch {
        if (!cancelled) setPreviewQuoteHash("");
      }
    }
    void computePreview();
    return () => {
      cancelled = true;
    };
  }, [
    activeConfig.contractId,
    activeConfig.networkPassphrase,
    formAgent,
    formMerchant,
    formAmountXlm,
    formNonce,
    formTtlSec,
    formResourceUri,
    snapshot?.cap88Timing?.closeTimeSec,
  ]);

  const handleApplyBinding = () => {
    const updated = resolveRuntimeConfig({
      contractId: contractInput.trim(),
      agentAddress: agentInput.trim(),
      tenantId: tenantInput.trim(),
      escrowQuoteHash: escrowHashInput.trim(),
      source: "manual_override",
    });
    setActiveConfig(updated);
    if (agentInput.trim() && !formAgent.trim()) {
      setFormAgent(agentInput.trim());
    }
    void refreshLiveState(updated, tenantInput, agentInput, escrowHashInput);
  };

  const handleConnectWallet = async () => {
    setConnectingWallet(true);
    try {
      const next = await connectFreighterWallet();
      setWallet(next);
      if (next.status === "connected" && next.address && !formAgent.trim()) {
        setFormAgent(next.address);
      }
    } finally {
      setConnectingWallet(false);
    }
  };

  const handleCopyMuxed = async () => {
    if (!snapshot?.muxedDepositAddress) return;
    try {
      await navigator.clipboard.writeText(snapshot.muxedDepositAddress);
      setCopiedMuxed(true);
      setTimeout(() => setCopiedMuxed(false), 1800);
    } catch {
      // Clipboard API may be unavailable in headless environments.
    }
  };

  const buildQuoteInvocationArgs = async (): Promise<
    { ok: true; args: xdr.ScVal[]; quoteHashHex: string } | { ok: false; error: string }
  > => {
    const stroops = parseXlmToStroops(formAmountXlm);
    if (!stroops) {
      return { ok: false, error: "Amount must be a positive XLM decimal (up to 7 decimals)." };
    }
    const agentAddr = formAgent.trim() || wallet.address || "";
    const merchantAddr = formMerchant.trim();
    if (!StrKey.isValidEd25519PublicKey(agentAddr) && !StrKey.isValidContract(agentAddr)) {
      return { ok: false, error: "Enter a valid Stellar G... or C... Agent address." };
    }
    if (!StrKey.isValidEd25519PublicKey(merchantAddr) && !StrKey.isValidContract(merchantAddr)) {
      return { ok: false, error: "Enter a valid Stellar G... or C... Merchant address." };
    }
    if (!/^\d+$/.test(formNonce.trim())) {
      return { ok: false, error: "Nonce must be a non-negative u64 integer." };
    }
    if (!/^\d+$/.test(formTtlSec.trim())) {
      return { ok: false, error: "Expiry TTL must be a positive integer in seconds (<= 3600)." };
    }
    const ttl = BigInt(formTtlSec.trim());
    if (ttl <= 0n || ttl > 3600n) {
      return { ok: false, error: "Expiry TTL must be between 1 and 3,600 seconds (MAX_QUOTE_TTL_S)." };
    }
    const baseSec =
      snapshot?.cap88Timing?.closeTimeSec ?? BigInt(Math.floor(Date.now() / 1000));
    const expiresAtSec = baseSec + ttl;

    const computed = await computeCanonicalQuoteHash({
      networkPassphrase: activeConfig.networkPassphrase,
      contractId: activeConfig.contractId,
      agentAddress: agentAddr,
      merchantAddress: merchantAddr,
      amountStroops: stroops,
      nonce: BigInt(formNonce.trim()),
      expiresAtSec,
      resourceUri: formResourceUri.trim() || "https://api.orbitgate.demo/v1/inference",
    });
    const quoteScVal = buildOgQuoteScVal({
      quoteHashBytes: computed.quoteHashBytes,
      merchantAddress: merchantAddr,
      amountStroops: stroops,
      nonce: BigInt(formNonce.trim()),
      expiresAtSec,
      resourceUriHashBytes: computed.resourceUriHashBytes,
    });
    return {
      ok: true,
      args: [Address.fromString(agentAddr).toScVal(), quoteScVal],
      quoteHashHex: computed.quoteHashHex,
    };
  };

  const handleSimulateQuoteAction = async () => {
    setActionBusy(true);
    setSimOutcome(null);
    setSubmitOutcome(null);
    setLiveStatusLine(`Simulating ${quoteActionMode} on Testnet RPC...`);
    try {
      const built = await buildQuoteInvocationArgs();
      if (!built.ok) {
        setSimOutcome({
          ok: false,
          minResourceFee: null,
          latestLedger: null,
          decodedError: null,
          rawError: built.error,
          returnSummary: null,
          simulatedAtMs: Date.now(),
        });
        setLiveStatusLine(null);
        return;
      }
      const outcome = await simulateContractInvocation(
        activeConfig,
        wallet.address || formAgent.trim() || null,
        quoteActionMode,
        built.args
      );
      setSimOutcome(outcome);
      setLiveStatusLine(null);
    } finally {
      setActionBusy(false);
    }
  };

  const handleSubmitQuoteAction = async () => {
    if (wallet.status !== "connected" || !wallet.address) return;
    setActionBusy(true);
    setSubmitOutcome(null);
    setLivePollPhase(null);
    try {
      const built = await buildQuoteInvocationArgs();
      if (!built.ok) {
        setSubmitOutcome({
          ok: false,
          rejectedByUser: false,
          resimulatedCount: 0,
          txHash: null,
          pollResult: null,
          decodedError: null,
          message: built.error,
        });
        return;
      }
      const result = await submitContractInvocationWithFreighter(
        activeConfig,
        wallet.address,
        quoteActionMode,
        built.args,
        (statusText, phase) => {
          setLiveStatusLine(statusText);
          if (phase) setLivePollPhase(phase);
        }
      );
      setSubmitOutcome(result);
      setLiveStatusLine(null);
      if (result.ok) {
        if (quoteActionMode === "open_escrow_x402") {
          setEscrowHashInput(built.quoteHashHex);
        }
        await refreshLiveState(
          activeConfig,
          tenantInput,
          agentInput,
          quoteActionMode === "open_escrow_x402" ? built.quoteHashHex : escrowHashInput
        );
      }
    } finally {
      setActionBusy(false);
    }
  };

  const handleRunGuardrailProbe = async (kind: GuardrailProbeKind) => {
    setProbeBusy(kind);
    try {
      const latestCloseSec =
        snapshot?.cap88Timing?.closeTimeSec ?? BigInt(Math.floor(Date.now() / 1000));
      const res = await runNegativeGuardrailProbe(activeConfig, kind, {
        agentAddress: formAgent.trim() || agentInput.trim(),
        merchantAddress: formMerchant.trim() || activeConfig.defaultMerchantAddress,
        ownerAddress: snapshot?.config?.owner || activeConfig.defaultOwnerAddress,
        latestCloseSec,
      });
      setProbeResults((prev) => ({ ...prev, [kind]: res }));
    } finally {
      setProbeBusy(null);
    }
  };

  const handleEscrowAction = async (
    method: "release_escrow" | "refund_escrow",
    mode: "simulate" | "submit"
  ) => {
    const cleanHash = escrowHashInput.trim();
    if (!/^[0-9a-fA-F]{64}$/.test(cleanHash)) {
      const msg = "Enter a valid 64-character hex quote_hash for escrow inspection.";
      if (mode === "simulate") {
        setEscrowSimOutcome({
          ok: false,
          minResourceFee: null,
          latestLedger: null,
          decodedError: null,
          rawError: msg,
          returnSummary: null,
          simulatedAtMs: Date.now(),
        });
      } else {
        setEscrowSubmitOutcome({
          ok: false,
          rejectedByUser: false,
          resimulatedCount: 0,
          txHash: null,
          pollResult: null,
          decodedError: null,
          message: msg,
        });
      }
      return;
    }

    const hashVal = xdr.ScVal.scvBytes(hexToBytes(cleanHash));
    const callerAddr =
      wallet.address || snapshot?.escrow?.agent || snapshot?.config?.owner || formAgent.trim();

    let args: xdr.ScVal[];
    if (method === "release_escrow") {
      if (!StrKey.isValidEd25519PublicKey(callerAddr) && !StrKey.isValidContract(callerAddr)) {
        setEscrowSimOutcome({
          ok: false,
          minResourceFee: null,
          latestLedger: null,
          decodedError: null,
          rawError: "release_escrow requires a valid caller (agent or vault owner) address.",
          returnSummary: null,
          simulatedAtMs: Date.now(),
        });
        return;
      }
      args = [Address.fromString(callerAddr).toScVal(), hashVal];
    } else {
      const reason = /^\d+$/.test(escrowReasonCode.trim()) ? Number(escrowReasonCode.trim()) : 408;
      args = [hashVal, nativeToScVal(reason, { type: "u32" })];
    }

    setEscrowBusy(true);
    setEscrowSimOutcome(null);
    setEscrowSubmitOutcome(null);
    try {
      if (mode === "simulate") {
        const res = await simulateContractInvocation(activeConfig, callerAddr || null, method, args);
        setEscrowSimOutcome(res);
      } else if (wallet.status === "connected" && wallet.address) {
        const res = await submitContractInvocationWithFreighter(
          activeConfig,
          wallet.address,
          method,
          args,
          (statusText, phase) => {
            setLiveStatusLine(statusText);
            if (phase) setLivePollPhase(phase);
          }
        );
        setEscrowSubmitOutcome(res);
        setLiveStatusLine(null);
        if (res.ok) {
          await refreshLiveState(activeConfig, tenantInput, agentInput, cleanHash);
        }
      }
    } finally {
      setEscrowBusy(false);
    }
  };

  const canSignTx =
    wallet.status === "connected" &&
    Boolean(wallet.address) &&
    StrKey.isValidContract(activeConfig.contractId);

  const conservationBadgeClass =
    snapshot?.conservation.status === "PASS" || snapshot?.conservation.status === "SURPLUS_OK"
      ? "badge-green"
      : snapshot?.conservation.status === "DRIFT_ALERT"
        ? "badge-red"
        : "badge-amber";

  const nowLedgerSec = snapshot?.cap88Timing?.closeTimeSec ?? null;
  const escrowPartitionLabel = useMemo(() => {
    if (!snapshot?.escrow || nowLedgerSec === null) return null;
    const diff = snapshot.escrow.deadlineSec - nowLedgerSec;
    if (snapshot.escrow.status !== "Open") {
      return `Finalized (${snapshot.escrow.status})`;
    }
    if (diff > 0n) {
      return `Release window open (${diff.toString()}s remaining before deadline_s)`;
    }
    return `Deadline reached (${(-diff).toString()}s past deadline_s; refund_escrow unlocked)`;
  }, [snapshot?.escrow, nowLedgerSec]);

  return (
    <div className="app-shell">
      <header className="top-header">
        <div className="brand-group">
          <div className="brand-title-row">
            <h1 className="brand-title">OrbitGate</h1>
            <span className="badge badge-cyan">Protocol 30 Testnet</span>
            <span className="badge badge-green">Zero-Login Inspector</span>
          </div>
          <p className="brand-subtitle">
            Non-Custodial x402 AI Agent Settlement Vault: CAP-84 Muxed Tenants, CAP-87 ML-DSA-65 PQ
            Root, CAP-88 Sub-Second Telemetry
          </p>
        </div>

        <div className="wallet-controls">
          <button
            type="button"
            className="btn btn-sm"
            onClick={() =>
              void refreshLiveState(activeConfig, tenantInput, agentInput, escrowHashInput)
            }
            disabled={loadingSnapshot}
          >
            {loadingSnapshot ? "Syncing RPC..." : "Refresh Live State"}
          </button>

          {wallet.status === "connected" && wallet.address ? (
            <span className="badge badge-green mono" title={wallet.address}>
              <span className="dot dot-green" />
              {truncateMiddle(wallet.address, 5, 5)} ({wallet.network || "TESTNET"})
            </span>
          ) : (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => void handleConnectWallet()}
              disabled={connectingWallet}
            >
              {connectingWallet ? "Connecting..." : "Connect Freighter (Testnet)"}
            </button>
          )}
        </div>
      </header>

      {/* Freighter Network / Lock / Rejection Guard Banners */}
      {wallet.status === "wrong_network" && (
        <div className="banner banner-error" role="alert">
          <div>
            <strong>Network Passphrase Guard Blocked Signing:</strong> {wallet.message}
          </div>
          <button type="button" className="btn btn-sm" onClick={() => void handleConnectWallet()}>
            Re-check Freighter Network
          </button>
        </div>
      )}

      {(wallet.status === "locked" ||
        wallet.status === "rejected" ||
        wallet.status === "not_installed" ||
        wallet.status === "error") &&
        wallet.message && (
          <div className="banner banner-warn" role="status">
            <div>
              <strong>Freighter Status:</strong> {wallet.message}
            </div>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() =>
                setWallet({
                  status: "idle",
                  address: null,
                  network: null,
                  networkPassphrase: null,
                  message: null,
                })
              }
            >
              Dismiss
            </button>
          </div>
        )}

      {/* Fail-Closed RPC / Deployment Banner (Zero Fake Numbers) */}
      {snapshot?.rpcStatus === "DEGRADED" && (
        <div className="banner banner-error" role="alert">
          <div className="break-all">
            <strong>Fail-Closed Readback Alert:</strong> Live contract readback degraded. No mock
            data is substituted. {snapshot.diagnostics.join(" | ")}
          </div>
        </div>
      )}

      {snapshot?.rpcStatus === "AWAITING_CONTRACT" && (
        <div className="banner banner-info" role="status">
          <div className="break-all">
            <strong>Live Testnet RPC Connected (Protocol v{snapshot.protocolVersion ?? "?"}):</strong>{" "}
            Paste a deployed Testnet <span className="mono">C...</span> OrbitGate Vault ID below or
            drop <span className="mono">docs/testnet_deployment.json</span> to auto-bind live vault
            balances and <span className="mono">T01-T08</span> proofs.
          </div>
        </div>
      )}

      {/* Live Zero-Login Testnet Telemetry Strip */}
      <section className="telemetry-strip" aria-label="Live Testnet Telemetry">
        <div className="telemetry-cell">
          <div className="telemetry-label">Soroban Testnet RPC</div>
          <div className="telemetry-value">
            {snapshot ? (
              <span
                className={`badge ${snapshot.rpcHealthy ? "badge-green" : "badge-red"}`}
              >
                <span className={`dot ${snapshot.rpcHealthy ? "dot-green" : "dot-red"}`} />
                {snapshot.rpcHealthy ? "HEALTHY" : "DEGRADED"} ({snapshot.latencyMs} ms)
              </span>
            ) : (
              "Connecting..."
            )}
          </div>
        </div>

        <div className="telemetry-cell">
          <div className="telemetry-label">Protocol / Latest Ledger</div>
          <div className="telemetry-value mono">
            {snapshot?.latestLedgerSeq
              ? `P${snapshot.protocolVersion ?? "?"} | #${snapshot.latestLedgerSeq.toLocaleString()}`
              : "Awaiting RPC"}
          </div>
        </div>

        <div className="telemetry-cell">
          <div className="telemetry-label">CAP-88 Header Clock (ms)</div>
          <div className="telemetry-value mono">
            {snapshot?.cap88Timing?.closeTimeMs !== null &&
            snapshot?.cap88Timing?.closeTimeMs !== undefined
              ? `${snapshot.cap88Timing.closeTimeMs.toString()} ms`
              : snapshot?.cap88Timing
                ? `${snapshot.cap88Timing.closeTimeSec.toString()} s (header)`
                : "Pending"}
          </div>
        </div>

        <div className="telemetry-cell">
          <div className="telemetry-label">Horizon Testnet</div>
          <div className="telemetry-value mono">
            {snapshot?.horizon.reachable
              ? `P${snapshot.horizon.protocolVersion ?? "?"} | ${snapshot.horizon.latencyMs ?? 0} ms`
              : snapshot?.horizon.error === "syncing..."
                ? "Syncing..."
                : snapshot
                  ? `Unavailable (${snapshot.horizon.error ?? "timeout"})`
                  : "Checking..."}
          </div>
        </div>

        <div className="telemetry-cell">
          <div className="telemetry-label">Conservation Invariant</div>
          <div className="telemetry-value">
            <span className={`badge ${conservationBadgeClass}`}>
              {snapshot?.conservation.badgeText ?? "Conservation UNVERIFIED"}
            </span>
          </div>
        </div>
      </section>

      {/* Main Layout: Left 2/3 Interactive + State, Right 1/3 Read-Only Proof & Gaps Rail */}
      <main className="workspace-grid">
        <div className="primary-column">
          {/* Contract & Inspection Binding Card */}
          <section className="card" aria-label="Contract Binding">
            <div className="card-header">
              <div>
                <h2 className="card-title">Live Testnet Vault Inspector Binding</h2>
                <p className="card-subtitle">
                  Source:{" "}
                  <span className="mono">{activeConfig.deploymentSource}</span> | Network:{" "}
                  <span className="mono">{TESTNET_NETWORK_PASSPHRASE}</span>
                </p>
              </div>
              {StrKey.isValidContract(activeConfig.contractId) && (
                <div className="proof-links">
                  <a
                    href={stellarExpertContractUrl(activeConfig.contractId)}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Stellar Expert
                  </a>
                  <a
                    href={stellarLabContractUrl(activeConfig.contractId)}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Stellar Lab
                  </a>
                </div>
              )}
            </div>

            <div className="form-grid form-grid-2">
              <div className="field">
                <label htmlFor="vault-contract-id">Vault Contract ID (C...)</label>
                <input
                  id="vault-contract-id"
                  className="input mono"
                  value={contractInput}
                  onChange={(e) => setContractInput(e.target.value)}
                  placeholder="C... (auto-loaded from docs/testnet_deployment.json or paste here)"
                />
              </div>

              <div className="field">
                <label htmlFor="inspect-agent">Agent Address (G...)</label>
                <input
                  id="inspect-agent"
                  className="input mono"
                  value={agentInput}
                  onChange={(e) => setAgentInput(e.target.value)}
                  placeholder="G... agent public key for mandate readback"
                />
              </div>

              <div className="field">
                <label htmlFor="inspect-tenant">CAP-84 Tenant ID (u64)</label>
                <input
                  id="inspect-tenant"
                  className="input mono"
                  value={tenantInput}
                  onChange={(e) => setTenantInput(e.target.value)}
                  placeholder="42"
                />
              </div>

              <div className="field">
                <label htmlFor="inspect-escrow">CAP-88 Escrow Quote Hash (64 hex)</label>
                <input
                  id="inspect-escrow"
                  className="input mono"
                  value={escrowHashInput}
                  onChange={(e) => setEscrowHashInput(e.target.value)}
                  placeholder="Optional 64-char hex quote_hash"
                />
              </div>
            </div>

            <div className="actions-row">
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={handleApplyBinding}
                disabled={loadingSnapshot}
              >
                {loadingSnapshot ? "Inspecting..." : "Bind & Inspect Live State"}
              </button>
              <span className="mono" style={{ fontSize: "11px", color: "var(--text-dim)" }}>
                XLM SAC: {truncateMiddle(activeConfig.xlmSacId, 8, 8)}
              </span>
            </div>
          </section>

          {/* Conservation Invariant & Vault Accounting Card */}
          <section className="card" aria-label="Vault Conservation and Balances">
            <div className="card-header">
              <div>
                <h2 className="card-title">On-Chain Vault Conservation & XLM SAC Solvency</h2>
                <p className="card-subtitle">
                  {snapshot?.conservation.detailText ??
                    "Live accounting drift and SAC solvency verification."}
                </p>
              </div>
              <span className={`badge ${conservationBadgeClass}`}>
                {snapshot?.conservation.badgeText ?? "Conservation UNVERIFIED"}
              </span>
            </div>

            <div className="kpi-grid">
              <div className="kpi-box">
                <div className="kpi-label">XLM SAC Balance</div>
                <div className="kpi-val mono">
                  {snapshot?.sacBalanceStroops !== null && snapshot?.sacBalanceStroops !== undefined
                    ? `${formatXlm(snapshot.sacBalanceStroops, 2)} XLM`
                    : "--"}
                </div>
                <div className="kpi-sub mono">
                  {snapshot?.sacBalanceStroops !== null && snapshot?.sacBalanceStroops !== undefined
                    ? `${snapshot.sacBalanceStroops.toString()} stroops`
                    : "Awaiting contract"}
                </div>
              </div>

              <div className="kpi-box">
                <div className="kpi-label">Total Deposited</div>
                <div className="kpi-val mono">
                  {snapshot?.config ? `${formatXlm(snapshot.config.totalDeposited, 2)} XLM` : "--"}
                </div>
                <div className="kpi-sub mono">
                  {snapshot?.config ? `Paused: ${snapshot.config.paused ? "YES" : "NO"}` : "--"}
                </div>
              </div>

              <div className="kpi-box">
                <div className="kpi-label">Active Tenant Pool</div>
                <div className="kpi-val mono">
                  {snapshot?.config
                    ? `${formatXlm(snapshot.config.totalTenantBalance, 2)} XLM`
                    : "--"}
                </div>
                <div className="kpi-sub mono">
                  Tenant #{snapshot?.inspectedTenantId.toString() ?? tenantInput}:{" "}
                  {snapshot?.tenantBalanceStroops !== null &&
                  snapshot?.tenantBalanceStroops !== undefined
                    ? `${formatXlm(snapshot.tenantBalanceStroops, 2)} XLM`
                    : "--"}
                </div>
              </div>

              <div className="kpi-box">
                <div className="kpi-label">Locked in Escrow</div>
                <div className="kpi-val mono">
                  {snapshot?.config ? `${formatXlm(snapshot.config.totalEscrowed, 2)} XLM` : "--"}
                </div>
                <div className="kpi-sub mono">
                  Refunded:{" "}
                  {snapshot?.config ? `${formatXlm(snapshot.config.totalRefunded, 2)} XLM` : "--"}
                </div>
              </div>

              <div className="kpi-box">
                <div className="kpi-label">Settled to Merchants</div>
                <div className="kpi-val mono">
                  {snapshot?.config ? `${formatXlm(snapshot.config.totalSettled, 2)} XLM` : "--"}
                </div>
                <div className="kpi-sub mono">
                  Withdrawn:{" "}
                  {snapshot?.config ? `${formatXlm(snapshot.config.totalWithdrawn, 2)} XLM` : "--"}
                </div>
              </div>

              <div className="kpi-box">
                <div className="kpi-label">Accounting Drift</div>
                <div className="kpi-val mono">
                  {snapshot?.config
                    ? `${snapshot.conservation.accountingDrift.toString()} stroops`
                    : "--"}
                </div>
                <div className="kpi-sub mono">
                  On-chain check:{" "}
                  {snapshot?.onChainConservation
                    ? snapshot.onChainConservation.accountingBalanced &&
                      snapshot.onChainConservation.solvent
                      ? "SOLVENT + BALANCED"
                      : "MISMATCH"
                    : "--"}
                </div>
              </div>
            </div>

            {/* 3 Protocol 30 Capability Pillars */}
            <div className="cap-grid" style={{ marginTop: "14px" }}>
              {/* CAP-84 */}
              <div className="cap-card">
                <div className="proof-header">
                  <span className="badge badge-cyan">CAP-84 Muxed</span>
                  <span className="mono" style={{ fontSize: "11px", color: "var(--text-muted)" }}>
                    tenant_id = {snapshot?.inspectedTenantId.toString() ?? tenantInput}
                  </span>
                </div>
                <div className="cap-kv">
                  <span className="cap-kv-label">Derived W... Deposit Target</span>
                  <span className="cap-kv-val mono break-all">
                    {snapshot?.muxedDepositAddress ?? "Bind a valid C... vault ID to derive W..."}
                  </span>
                </div>
                <div className="cap-kv">
                  <span className="cap-kv-label">Tenant Balance (Persistent Storage)</span>
                  <span className="cap-kv-val mono">
                    {snapshot?.tenantBalanceStroops !== null &&
                    snapshot?.tenantBalanceStroops !== undefined
                      ? `${formatXlm(snapshot.tenantBalanceStroops, 7)} XLM`
                      : "--"}
                  </span>
                </div>
                {snapshot?.muxedDepositAddress && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => void handleCopyMuxed()}
                  >
                    {copiedMuxed ? "Copied W... Address" : "Copy W... Address"}
                  </button>
                )}
              </div>

              {/* CAP-87 */}
              <div className="cap-card">
                <div className="proof-header">
                  <span className="badge badge-violet">CAP-87 ML-DSA-65</span>
                  <span
                    className={`badge ${snapshot?.pqRootKey.configured ? "badge-green" : "badge-neutral"}`}
                  >
                    {snapshot?.pqRootKey.configured ? "1,952 B PINNED" : "NOT READ"}
                  </span>
                </div>
                <div className="cap-kv">
                  <span className="cap-kv-label">PQ Root SHA-256 Fingerprint</span>
                  <span className="cap-kv-val mono break-all">
                    {snapshot?.pqRootKey.sha256Hex
                      ? truncateMiddle(snapshot.pqRootKey.sha256Hex, 12, 12)
                      : "Pending live vault readback"}
                  </span>
                </div>
                <div className="cap-kv">
                  <span className="cap-kv-label">Monotonic PQ Nonces</span>
                  <span className="cap-kv-val mono">
                    rotation_nonce: {snapshot?.config?.rotationNonce.toString() ?? "--"} |
                    pq_mandate_nonce: {snapshot?.config?.pqMandateNonce.toString() ?? "--"}
                  </span>
                </div>
                <div className="cap-kv">
                  <span className="cap-kv-label">Current Vault Owner</span>
                  <span className="cap-kv-val mono break-all">
                    {snapshot?.config?.owner ? (
                      <a
                        href={stellarExpertAccountUrl(snapshot.config.owner)}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {truncateMiddle(snapshot.config.owner, 8, 8)}
                      </a>
                    ) : (
                      "--"
                    )}
                  </span>
                </div>
              </div>

              {/* CAP-88 */}
              <div className="cap-card">
                <div className="proof-header">
                  <span className="badge badge-amber">CAP-88 Timing</span>
                  <span
                    className={`badge ${
                      snapshot?.cap88Timing?.div1000InvariantHolds === true
                        ? "badge-green"
                        : "badge-neutral"
                    }`}
                  >
                    {snapshot?.cap88Timing?.div1000InvariantHolds === true
                      ? "ms/1000 == s"
                      : "WHOLE-SEC"}
                  </span>
                </div>
                <div className="cap-kv">
                  <span className="cap-kv-label">Header Variant & Sub-Second Offset</span>
                  <span className="cap-kv-val mono break-all">
                    {snapshot?.cap88Timing
                      ? `${snapshot.cap88Timing.variant} (+${snapshot.cap88Timing.subSecondMs ?? 0} ms)`
                      : "Awaiting latest header XDR"}
                  </span>
                </div>
                <div className="cap-kv">
                  <span className="cap-kv-label">Contract Whole-Second Clock</span>
                  <span className="cap-kv-val mono">
                    {snapshot?.cap88Timing
                      ? `${snapshot.cap88Timing.closeTimeSec.toString()} s (dt == 0 safe)`
                      : "--"}
                  </span>
                </div>
                <div className="cap-kv">
                  <span className="cap-kv-label">Inspected Escrow State</span>
                  <span className="cap-kv-val mono">
                    {snapshot?.escrow
                      ? `${snapshot.escrow.status} (${formatXlm(snapshot.escrow.amount, 2)} XLM)`
                      : "No active escrow hash queried"}
                  </span>
                </div>
              </div>
            </div>

            {/* Mandate Readback Strip */}
            {snapshot?.mandate && (
              <div className="result-box" style={{ marginTop: "14px" }}>
                <div className="proof-header" style={{ marginBottom: "8px" }}>
                  <strong>
                    Active Agent Mandate (Tenant #{snapshot.mandate.tenantId.toString()})
                  </strong>
                  <span
                    className={`badge ${snapshot.mandate.active ? "badge-green" : "badge-red"}`}
                  >
                    {snapshot.mandate.active ? "ACTIVE" : "REVOKED"}
                  </span>
                </div>
                <div className="kpi-grid">
                  <div className="kpi-box">
                    <div className="kpi-label">Per-Call Cap</div>
                    <div className="kpi-val mono">
                      {formatXlm(snapshot.mandate.perCallCap, 2)} XLM
                    </div>
                  </div>
                  <div className="kpi-box">
                    <div className="kpi-label">
                      Rolling Window ({snapshot.mandate.windowSec.toString()}s)
                    </div>
                    <div className="kpi-val mono">
                      {formatXlm(snapshot.mandate.windowSpent, 2)} /{" "}
                      {formatXlm(snapshot.mandate.windowCap, 2)} XLM
                    </div>
                    <div className="progress-track">
                      <div
                        className="progress-fill"
                        style={{
                          width: `${Math.min(
                            100,
                            snapshot.mandate.windowCap > 0n
                              ? Number(
                                  (snapshot.mandate.windowSpent * 100n) / snapshot.mandate.windowCap
                                )
                              : 0
                          )}%`,
                        }}
                      />
                    </div>
                  </div>
                  <div className="kpi-box">
                    <div className="kpi-label">Lifetime Cap</div>
                    <div className="kpi-val mono">
                      {formatXlm(snapshot.mandate.lifetimeSpent, 2)} /{" "}
                      {formatXlm(snapshot.mandate.lifetimeCap, 2)} XLM
                    </div>
                    <div className="progress-track">
                      <div
                        className="progress-fill"
                        style={{
                          width: `${Math.min(
                            100,
                            snapshot.mandate.lifetimeCap > 0n
                              ? Number(
                                  (snapshot.mandate.lifetimeSpent * 100n) /
                                    snapshot.mandate.lifetimeCap
                                )
                              : 0
                          )}%`,
                        }}
                      />
                    </div>
                  </div>
                  <div className="kpi-box">
                    <div className="kpi-label">Escrow Window / Merchants</div>
                    <div className="kpi-val mono">
                      {snapshot.mandate.escrowDisputeSec.toString()}s |{" "}
                      {snapshot.mandate.allowedMerchants.length} allowed
                    </div>
                  </div>
                </div>
              </div>
            )}
          </section>

          {/* Interactive x402 Vault Console (Strictly Left 2/3) */}
          <section className="card" aria-label="Interactive x402 Vault Console">
            <div className="card-header">
              <div>
                <h2 className="card-title">Interactive x402 Vault Console</h2>
                <p className="card-subtitle">
                  Positioned in the left two-thirds so top-right Freighter popups never obscure
                  active inputs or live finality status.
                </p>
              </div>
              {livePollPhase && (
                <span className="badge badge-cyan mono">TX Poll: {livePollPhase}</span>
              )}
            </div>

            <div className="tab-bar" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "x402"}
                className={`tab-btn ${activeTab === "x402" ? "active" : ""}`}
                onClick={() => setActiveTab("x402")}
              >
                x402 Settle &amp; Escrow
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "guardrails"}
                className={`tab-btn ${activeTab === "guardrails" ? "active" : ""}`}
                onClick={() => setActiveTab("guardrails")}
              >
                CAP-87 &amp; Policy Guardrail Probes
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "escrow"}
                className={`tab-btn ${activeTab === "escrow" ? "active" : ""}`}
                onClick={() => setActiveTab("escrow")}
              >
                CAP-88 Escrow Release / Refund
              </button>
            </div>

            {/* TAB 1: x402 Settle / Open Escrow */}
            {activeTab === "x402" && (
              <div>
                <div className="actions-row" style={{ marginTop: 0, marginBottom: "12px" }}>
                  <button
                    type="button"
                    className={`btn btn-sm ${quoteActionMode === "settle_x402" ? "btn-primary" : ""}`}
                    onClick={() => setQuoteActionMode("settle_x402")}
                  >
                    Direct settle_x402
                  </button>
                  <button
                    type="button"
                    className={`btn btn-sm ${
                      quoteActionMode === "open_escrow_x402" ? "btn-primary" : ""
                    }`}
                    onClick={() => setQuoteActionMode("open_escrow_x402")}
                  >
                    Escrowed open_escrow_x402
                  </button>
                </div>

                <div className="form-grid form-grid-2">
                  <div className="field">
                    <label htmlFor="x402-agent">Agent Signer Address (G...)</label>
                    <input
                      id="x402-agent"
                      className="input mono"
                      value={formAgent}
                      onChange={(e) => setFormAgent(e.target.value)}
                      placeholder="G... authorized agent address"
                    />
                  </div>

                  <div className="field">
                    <label htmlFor="x402-merchant">Allowlisted Merchant (G...)</label>
                    <input
                      id="x402-merchant"
                      className="input mono"
                      value={formMerchant}
                      onChange={(e) => setFormMerchant(e.target.value)}
                      placeholder="G... allowlisted API merchant"
                    />
                  </div>
                </div>

                <div className="form-grid form-grid-3" style={{ marginTop: "10px" }}>
                  <div className="field">
                    <label htmlFor="x402-amount">Amount (XLM)</label>
                    <input
                      id="x402-amount"
                      className="input mono"
                      value={formAmountXlm}
                      onChange={(e) => setFormAmountXlm(e.target.value)}
                      placeholder="2.0"
                    />
                  </div>

                  <div className="field">
                    <label htmlFor="x402-nonce">Replay Nonce (u64)</label>
                    <input
                      id="x402-nonce"
                      className="input mono"
                      value={formNonce}
                      onChange={(e) => setFormNonce(e.target.value)}
                      placeholder="101"
                    />
                  </div>

                  <div className="field">
                    <label htmlFor="x402-ttl">Whole-Sec TTL (1..3600s)</label>
                    <input
                      id="x402-ttl"
                      className="input mono"
                      value={formTtlSec}
                      onChange={(e) => setFormTtlSec(e.target.value)}
                      placeholder="300"
                    />
                  </div>
                </div>

                <div className="field" style={{ marginTop: "10px" }}>
                  <label htmlFor="x402-uri">x402 Resource URI (hashed into quote_hash)</label>
                  <input
                    id="x402-uri"
                    className="input mono"
                    value={formResourceUri}
                    onChange={(e) => setFormResourceUri(e.target.value)}
                  />
                </div>

                <div className="result-box" style={{ marginTop: "10px" }}>
                  <div className="cap-kv-label">
                    Canonical OG_X402_QUOTE_V1 SHA-256 Digest (Preview)
                  </div>
                  <div className="mono break-all" style={{ marginTop: "3px" }}>
                    {previewQuoteHash ||
                      "Bind a valid C... contract ID and G... agent/merchant addresses to compute digest."}
                  </div>
                </div>

                <div className="actions-row">
                  <button
                    type="button"
                    className="btn"
                    onClick={() => void handleSimulateQuoteAction()}
                    disabled={actionBusy || !StrKey.isValidContract(activeConfig.contractId)}
                  >
                    Simulate on Testnet (Zero-Login)
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => void handleSubmitQuoteAction()}
                    disabled={actionBusy || !canSignTx}
                    title={
                      canSignTx
                        ? "Sign and submit on Stellar Testnet"
                        : "Connect Freighter on Stellar Testnet and bind a valid C... vault"
                    }
                  >
                    Sign &amp; Submit via Freighter
                  </button>
                </div>

                {liveStatusLine && (
                  <div className="result-box mono" role="status">
                    {liveStatusLine}
                  </div>
                )}

                {simOutcome && (
                  <div className={`result-box ${simOutcome.ok ? "ok" : "err"}`}>
                    <div className="proof-header">
                      <strong>
                        {simOutcome.ok
                          ? "Pre-Flight Simulation PASS"
                          : `Simulation Blocked: ${simOutcome.decodedError?.name ?? "Invalid Input"}`}
                      </strong>
                      {simOutcome.minResourceFee && (
                        <span className="badge badge-cyan mono">
                          Est. Fee: {simOutcome.minResourceFee} stroops
                        </span>
                      )}
                    </div>
                    <p className="break-all" style={{ margin: "6px 0 0" }}>
                      {simOutcome.ok
                        ? `Return payload: ${simOutcome.returnSummary}`
                        : simOutcome.decodedError
                          ? `${simOutcome.decodedError.code ? `#${simOutcome.decodedError.code} ` : ""}${simOutcome.decodedError.summary}`
                          : simOutcome.rawError}
                    </p>
                  </div>
                )}

                {submitOutcome && (
                  <div className={`result-box ${submitOutcome.ok ? "ok" : "err"}`}>
                    <div className="proof-header">
                      <strong>
                        {submitOutcome.ok
                          ? "Testnet Transaction Confirmed"
                          : submitOutcome.rejectedByUser
                            ? "Freighter Signature Cancelled"
                            : "Submission Stopped"}
                      </strong>
                      {submitOutcome.resimulatedCount > 0 && (
                        <span className="badge badge-amber">
                          Auto Re-Simulated x{submitOutcome.resimulatedCount}
                        </span>
                      )}
                    </div>
                    <p className="break-all" style={{ margin: "6px 0 0" }}>
                      {submitOutcome.message}
                    </p>
                    {submitOutcome.txHash && (
                      <div className="proof-links" style={{ marginTop: "6px" }}>
                        <a
                          href={stellarExpertTxUrl(submitOutcome.txHash)}
                          target="_blank"
                          rel="noreferrer"
                        >
                          View on Stellar Expert
                        </a>
                        <a
                          href={horizonTxUrl(submitOutcome.txHash, activeConfig.horizonUrl)}
                          target="_blank"
                          rel="noreferrer"
                        >
                          Horizon Proof JSON
                        </a>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* TAB 2: CAP-87 & Policy Negative Guardrail Probes */}
            {activeTab === "guardrails" && (
              <div className="probe-list">
                <p className="card-subtitle" style={{ margin: 0 }}>
                  Run live read-only Testnet simulations (no wallet needed) proving OrbitGate
                  rejects forged post-quantum signatures, replayed nonces, and over-cap spend calls
                  before any token transfer occurs.
                </p>

                {(
                  [
                    {
                      kind: "pq_bitflip" as const,
                      title: "1. CAP-87 1-Bit ML-DSA-65 Signature Flip (rotate_owner_pq)",
                      desc: "Submits a 3,309-byte FIPS 204 signature with bit 0 flipped against the pinned 1,952-byte root key.",
                      expected: "Error(Crypto, InvalidInput)",
                    },
                    {
                      kind: "replay_nonce" as const,
                      title: "2. Replay Protection Check (settle_x402, nonce = 1)",
                      desc: "Re-submits already-consumed quote nonce 1 against Persistent UsedNonce storage.",
                      expected: "OgError #1007 (NonceReplayed)",
                    },
                    {
                      kind: "over_cap" as const,
                      title: "3. Per-Call Spend Cap Check (15.00 XLM > 5.00 XLM Cap)",
                      desc: "Attempts a 15 XLM quote against a 5 XLM per-call mandate limit.",
                      expected: "OgError #1009 (PerCallCapExceeded)",
                    },
                  ] as const
                ).map((item) => {
                  const res = probeResults[item.kind];
                  return (
                    <div key={item.kind} className="probe-item">
                      <div className="probe-top">
                        <div>
                          <strong>{item.title}</strong>
                          <div style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                            {item.desc}
                          </div>
                        </div>
                        <button
                          type="button"
                          className="btn btn-danger btn-sm"
                          onClick={() => void handleRunGuardrailProbe(item.kind)}
                          disabled={
                            probeBusy !== null || !StrKey.isValidContract(activeConfig.contractId)
                          }
                        >
                          {probeBusy === item.kind ? "Probing RPC..." : "Run Live Probe"}
                        </button>
                      </div>

                      <div style={{ fontSize: "11px", color: "var(--text-dim)" }}>
                        Expected Guard: <span className="mono">{item.expected}</span>
                      </div>

                      {res && (
                        <div className={`result-box ${res.blockedAsExpected ? "ok" : "err"}`}>
                          <div className="proof-header">
                            <span
                              className={`badge ${
                                res.blockedAsExpected ? "badge-green" : "badge-red"
                              }`}
                            >
                              {res.blockedAsExpected
                                ? "BLOCKED AS EXPECTED"
                                : "UNEXPECTEDLY SUCCEEDED"}
                            </span>
                            <span className="mono" style={{ fontSize: "11px" }}>
                              {res.decodedError?.code ? `#${res.decodedError.code} ` : ""}
                              {res.decodedError?.name ?? "HostTrap"} ({res.latencyMs} ms)
                            </span>
                          </div>
                          <div className="break-all" style={{ marginTop: "5px" }}>
                            {res.decodedError?.summary ?? res.rawMessage}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {/* TAB 3: CAP-88 Escrow Release / Refund Inspector */}
            {activeTab === "escrow" && (
              <div>
                <p className="card-subtitle" style={{ margin: "0 0 12px" }}>
                  Strict CAP-88 whole-second partition: <span className="mono">release_escrow</span>{" "}
                  is valid strictly while <span className="mono">now_s &lt; deadline_s</span>;{" "}
                  <span className="mono">refund_escrow</span> unlocks permissionlessly at{" "}
                  <span className="mono">now_s &gt;= deadline_s</span>.
                </p>

                <div className="form-grid form-grid-2">
                  <div className="field">
                    <label htmlFor="escrow-hash-action">Escrow Quote Hash (64 hex)</label>
                    <input
                      id="escrow-hash-action"
                      className="input mono"
                      value={escrowHashInput}
                      onChange={(e) => setEscrowHashInput(e.target.value)}
                      placeholder="64-character hex quote_hash"
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="escrow-reason-code">Refund Reason Code (u32)</label>
                    <input
                      id="escrow-reason-code"
                      className="input mono"
                      value={escrowReasonCode}
                      onChange={(e) => setEscrowReasonCode(e.target.value)}
                      placeholder="408"
                    />
                  </div>
                </div>

                {snapshot?.escrow ? (
                  <div className="result-box" style={{ marginTop: "12px" }}>
                    <div className="proof-header">
                      <strong>Live Escrow Record</strong>
                      <span
                        className={`badge ${
                          snapshot.escrow.status === "Open"
                            ? "badge-amber"
                            : snapshot.escrow.status === "Released"
                              ? "badge-green"
                              : "badge-cyan"
                        }`}
                      >
                        {snapshot.escrow.status}
                      </span>
                    </div>
                    <div className="kpi-grid">
                      <div className="kpi-box">
                        <div className="kpi-label">Locked Amount</div>
                        <div className="kpi-val mono">
                          {formatXlm(snapshot.escrow.amount, 2)} XLM
                        </div>
                      </div>
                      <div className="kpi-box">
                        <div className="kpi-label">Opened At (s)</div>
                        <div className="kpi-val mono">
                          {snapshot.escrow.openedAtSec.toString()}
                        </div>
                      </div>
                      <div className="kpi-box">
                        <div className="kpi-label">Deadline (s)</div>
                        <div className="kpi-val mono">
                          {snapshot.escrow.deadlineSec.toString()}
                        </div>
                      </div>
                      <div className="kpi-box">
                        <div className="kpi-label">Tenant ID</div>
                        <div className="kpi-val mono">#{snapshot.escrow.tenantId.toString()}</div>
                      </div>
                    </div>
                    {escrowPartitionLabel && (
                      <div className="mono" style={{ marginTop: "8px", fontSize: "12px" }}>
                        Timeline: {escrowPartitionLabel}
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="result-box">
                    No active escrow loaded. Paste a 64-char hex <span className="mono">quote_hash</span>{" "}
                    and click &quot;Bind &amp; Inspect Live State&quot; above.
                  </div>
                )}

                <div className="actions-row">
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => void handleEscrowAction("release_escrow", "simulate")}
                    disabled={escrowBusy || !StrKey.isValidContract(activeConfig.contractId)}
                  >
                    Simulate release_escrow
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => void handleEscrowAction("refund_escrow", "simulate")}
                    disabled={escrowBusy || !StrKey.isValidContract(activeConfig.contractId)}
                  >
                    Simulate refund_escrow
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => void handleEscrowAction("release_escrow", "submit")}
                    disabled={escrowBusy || !canSignTx}
                  >
                    Sign release_escrow
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    onClick={() => void handleEscrowAction("refund_escrow", "submit")}
                    disabled={escrowBusy || !canSignTx}
                  >
                    Sign refund_escrow
                  </button>
                </div>

                {escrowSimOutcome && (
                  <div className={`result-box ${escrowSimOutcome.ok ? "ok" : "err"}`}>
                    <strong>
                      {escrowSimOutcome.ok
                        ? "Escrow Simulation PASS"
                        : `Escrow Simulation Blocked (${escrowSimOutcome.decodedError?.name ?? "Error"})`}
                    </strong>
                    <div className="break-all" style={{ marginTop: "4px" }}>
                      {escrowSimOutcome.ok
                        ? escrowSimOutcome.returnSummary
                        : escrowSimOutcome.decodedError?.summary ?? escrowSimOutcome.rawError}
                    </div>
                  </div>
                )}

                {escrowSubmitOutcome && (
                  <div className={`result-box ${escrowSubmitOutcome.ok ? "ok" : "err"}`}>
                    <strong>
                      {escrowSubmitOutcome.ok ? "Escrow TX Confirmed" : "Escrow TX Not Confirmed"}
                    </strong>
                    <div className="break-all" style={{ marginTop: "4px" }}>
                      {escrowSubmitOutcome.message}
                    </div>
                    {escrowSubmitOutcome.txHash && (
                      <div className="proof-links" style={{ marginTop: "6px" }}>
                        <a
                          href={stellarExpertTxUrl(escrowSubmitOutcome.txHash)}
                          target="_blank"
                          rel="noreferrer"
                        >
                          Stellar Expert
                        </a>
                        <a
                          href={horizonTxUrl(escrowSubmitOutcome.txHash, activeConfig.horizonUrl)}
                          target="_blank"
                          rel="noreferrer"
                        >
                          Horizon JSON
                        </a>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </section>
        </div>

        {/* Right 1/3 Read-Only Proof, Event Feed & Honest Gaps Rail */}
        <aside className="rail-column" aria-label="On-Chain Proofs and Architecture Gaps">
          <section className="card">
            <div className="card-header">
              <div>
                <h2 className="card-title">Live Testnet Proofs (T01-T08)</h2>
                <p className="card-subtitle">
                  Direct Stellar Expert &amp; Horizon links loaded from{" "}
                  <span className="mono">docs/testnet_deployment.json</span>.
                </p>
              </div>
            </div>

            <div className="proof-list">
              {activeConfig.proofs.map((proof) => (
                <div key={proof.id} className="proof-item">
                  <div className="proof-header">
                    <span className="mono" style={{ fontWeight: 700, color: "#ffffff" }}>
                      {proof.id} - {proof.label}
                    </span>
                    <span
                      className={`badge ${
                        proof.observedStatus === "CONFIRMED"
                          ? "badge-green"
                          : proof.observedStatus === "REJECTED_AS_EXPECTED"
                            ? "badge-violet"
                            : "badge-neutral"
                      }`}
                    >
                      {proof.observedStatus === "CONFIRMED"
                        ? "CONFIRMED"
                        : proof.observedStatus === "REJECTED_AS_EXPECTED"
                          ? "BLOCKED OK"
                          : proof.capability}
                    </span>
                  </div>
                  <div style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                    {proof.description}
                  </div>
                  {proof.txHash ? (
                    <div className="proof-links mono">
                      <a href={stellarExpertTxUrl(proof.txHash)} target="_blank" rel="noreferrer">
                        Expert: {truncateMiddle(proof.txHash, 6, 6)}
                      </a>
                      <a
                        href={horizonTxUrl(proof.txHash, activeConfig.horizonUrl)}
                        target="_blank"
                        rel="noreferrer"
                      >
                        Horizon JSON
                      </a>
                      {proof.ledgerSeq && (
                        <span style={{ color: "var(--text-dim)" }}>L#{proof.ledgerSeq}</span>
                      )}
                    </div>
                  ) : (
                    <div style={{ fontSize: "11px", color: "var(--text-dim)" }}>
                      Expected: {proof.expectedOutcome}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </section>

          <section className="card">
            <div className="card-header">
              <div>
                <h2 className="card-title">Recent Contract Events</h2>
                <p className="card-subtitle">
                  Live Soroban <span className="mono">getEvents</span> feed (last 2,000 ledgers).
                </p>
              </div>
              <span className="badge badge-neutral mono">
                {snapshot?.recentEvents.length ?? 0} events
              </span>
            </div>

            {snapshot && snapshot.recentEvents.length > 0 ? (
              <div className="event-list">
                {snapshot.recentEvents.map((ev) => (
                  <div key={ev.id} className="event-item">
                    <div className="proof-header">
                      <span className="badge badge-cyan mono">{ev.topic}</span>
                      <span className="mono" style={{ color: "var(--text-dim)" }}>
                        L#{ev.ledger}
                      </span>
                    </div>
                    <div style={{ marginTop: "4px" }}>{ev.summary}</div>
                    <div className="proof-links mono" style={{ marginTop: "3px" }}>
                      {ev.amountStroops !== null && (
                        <span>{formatXlm(ev.amountStroops, 2)} XLM</span>
                      )}
                      {ev.txHash && (
                        <a href={stellarExpertTxUrl(ev.txHash)} target="_blank" rel="noreferrer">
                          tx {truncateMiddle(ev.txHash, 5, 5)}
                        </a>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div style={{ fontSize: "12px", color: "var(--text-dim)" }}>
                No contract events observed in the active ledger window yet.
              </div>
            )}
          </section>

          <section className="card" aria-label="Current Gaps Before Mainnet">
            <div className="card-header">
              <div>
                <h2 className="card-title">Current Gaps Before Mainnet</h2>
                <p className="card-subtitle">
                  Transparent engineering boundaries for judge review.
                </p>
              </div>
              <span className="badge badge-amber">Testnet Scope</span>
            </div>

            <ul className="gaps-list">
              {MAINNET_GAPS.map((gap) => (
                <li key={gap.title} className="gap-item">
                  <div className="gap-title">{gap.title}</div>
                  <p className="gap-desc">{gap.detail}</p>
                </li>
              ))}
            </ul>
          </section>
        </aside>
      </main>

      <footer className="footer-note">
        <span>
          OrbitGate Protocol 30 Inspector | MIT Licensed | Zero-Login Stellar Testnet Readback
        </span>
        <span className="mono">
          {snapshot ? `Last RPC sync: ${snapshot.fetchedAtIso}` : "Initializing RPC sync..."}
        </span>
      </footer>
    </div>
  );
}
export default App;
