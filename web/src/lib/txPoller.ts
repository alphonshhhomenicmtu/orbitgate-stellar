export type TxPollPhase =
  | "NOT_FOUND"
  | "PENDING"
  | "SUCCESS"
  | "FAILED"
  | "TIMEOUT";

export interface RawTxPollResponse {
  status: "NOT_FOUND" | "PENDING" | "SUCCESS" | "FAILED";
  ledger?: number;
  errorMessage?: string;
  returnValue?: unknown;
}

export interface TxPollResult {
  txHash: string;
  status: "SUCCESS" | "FAILED" | "TIMEOUT";
  ledger: number | null;
  attempts: number;
  elapsedMs: number;
  transitions: TxPollPhase[];
  errorMessage: string | null;
  returnValue?: unknown;
}

export interface TxPollOptions {
  maxAttempts?: number;
  intervalMs?: number;
  timeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  onPhaseChange?: (phase: TxPollPhase, attempt: number) => void;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

export async function pollTransactionStatus(
  txHash: string,
  pollFn: (hash: string) => Promise<RawTxPollResponse>,
  options: TxPollOptions = {}
): Promise<TxPollResult> {
  const maxAttempts = options.maxAttempts ?? 20;
  const intervalMs = options.intervalMs ?? 1500;
  const timeoutMs = options.timeoutMs ?? 30_000;
  const sleep = options.sleep ?? defaultSleep;
  const now = options.now ?? (() => Date.now());
  const startMs = now();

  const transitions: TxPollPhase[] = [];
  const recordPhase = (phase: TxPollPhase, attempt: number) => {
    if (transitions[transitions.length - 1] !== phase) {
      transitions.push(phase);
    }
    options.onPhaseChange?.(phase, attempt);
  };

  let attempts = 0;

  while (attempts < maxAttempts) {
    attempts += 1;
    const response = await pollFn(txHash);

    if (response.status === "SUCCESS") {
      recordPhase("SUCCESS", attempts);
      return {
        txHash,
        status: "SUCCESS",
        ledger: response.ledger ?? null,
        attempts,
        elapsedMs: Math.max(0, now() - startMs),
        transitions,
        errorMessage: null,
        returnValue: response.returnValue,
      };
    }

    if (response.status === "FAILED") {
      recordPhase("FAILED", attempts);
      return {
        txHash,
        status: "FAILED",
        ledger: response.ledger ?? null,
        attempts,
        elapsedMs: Math.max(0, now() - startMs),
        transitions,
        errorMessage: response.errorMessage ?? "Transaction failed on-chain.",
      };
    }

    // 3-state progression: first unseen poll reports NOT_FOUND, subsequent waiting polls
    // or explicit PENDING status report PENDING while awaiting ledger finality.
    const nextPhase: TxPollPhase =
      response.status === "PENDING"
        ? "PENDING"
        : transitions.length === 0
          ? "NOT_FOUND"
          : "PENDING";
    recordPhase(nextPhase, attempts);

    const elapsed = Math.max(0, now() - startMs);
    if (attempts >= maxAttempts || elapsed >= timeoutMs) {
      recordPhase("TIMEOUT", attempts);
      return {
        txHash,
        status: "TIMEOUT",
        ledger: null,
        attempts,
        elapsedMs: elapsed,
        transitions,
        errorMessage: `Timed out after ${attempts} polls (${elapsed} ms) waiting for Testnet finality.`,
      };
    }

    await sleep(intervalMs);
  }

  recordPhase("TIMEOUT", attempts);
  return {
    txHash,
    status: "TIMEOUT",
    ledger: null,
    attempts,
    elapsedMs: Math.max(0, now() - startMs),
    transitions,
    errorMessage: `Timed out after ${attempts} polls waiting for Testnet finality.`,
  };
}
