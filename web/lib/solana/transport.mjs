export const MAINNET_GENESIS = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
export const MAINNET_ENDPOINTS = ["https://solana-rpc.publicnode.com", "https://api.mainnet-beta.solana.com"];

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const retryable = (response) => response.status === 429 || response.status >= 500;

export async function verifiedMainnetEndpoints(endpoints, fetcher = globalThis.fetch) {
  const checks = await Promise.allSettled(endpoints.map(async (endpoint) => {
    const response = await fetcher(endpoint, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getGenesisHash", params: [] }), signal: AbortSignal.timeout(8000) });
    const result = await response.json();
    if (!response.ok || result.result !== MAINNET_GENESIS) throw new Error("Unauthorized RPC network.");
    return endpoint;
  }));
  const verified = checks.filter((result) => result.status === "fulfilled").map((result) => result.value);
  if (!verified.length) throw new Error("Could not verify a Solana mainnet connection. Try again.");
  return verified;
}

export function resilientRpcFetch(endpoints, { fetcher = globalThis.fetch, delay = pause, attempts = 4 } = {}) {
  if (!endpoints.length) throw new Error("A verified mainnet connection is required.");
  let preferred = 0;
  return async (_input, init = {}) => {
    let scan = false;
    try { scan = typeof init.body === "string" && JSON.parse(init.body).method === "getProgramAccounts"; }
    catch { /* Let the RPC handle invalid requests. */ }
    const start = preferred;
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (init.signal?.aborted) throw init.signal.reason;
      const index = (start + attempt) % endpoints.length;
      try {
        const timeout = AbortSignal.timeout(8000);
        const response = await fetcher(endpoints[index], { ...init,
          signal: init.signal ? AbortSignal.any([init.signal, timeout]) : timeout });
        if (retryable(response) || scan && response.status === 403) {
          await response.arrayBuffer();
          throw new Error("The RPC connection is temporarily unavailable.");
        }
        if (response.ok) {
          let rpcError;
          try { rpcError = (await response.clone().json()).error; } catch { /* The RPC client validates malformed bodies. */ }
          const scanUnsupported = scan && ([-32601, -32010].includes(rpcError?.code)
            || rpcError?.code === -32602 && /index|disabled|not supported|not allowed|not available/i.test(rpcError.message ?? ""));
          if ([429, -32005, -32016].includes(rpcError?.code) || scanUnsupported) {
            await response.arrayBuffer();
            throw new Error("The RPC node is rate limited or temporarily behind.");
          }
        }
        preferred = index;
        return response;
      } catch (error) {
        if (init.signal?.aborted) throw error;
        if (attempt + 1 === attempts) throw new Error("Could not connect to Solana after several attempts. Confirmed data is saved; refresh the status before continuing.");
        await delay(300 * (attempt + 1));
      }
    }
    throw new Error("No RPC attempts are available.");
  };
}

export async function deploymentPrice(fetcher = globalThis.fetch, delay = pause) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetcher("https://api.coinbase.com/v2/prices/SOL-USD/spot", { signal: AbortSignal.timeout(8000) });
      const body = await response.json(), price = Number(body.data?.amount);
      if (!response.ok || body.data?.base !== "SOL" || body.data?.currency !== "USD" || !Number.isFinite(price) || price <= 0) throw new Error("Invalid price quote.");
      return price;
    } catch {
      if (attempt === 2) throw new Error("Could not refresh the SOL/USD price to check the 10 USD limit. Nothing was sent; try again.");
      await delay(300 * (attempt + 1));
    }
  }
}

// Confirm the exact signature and requested commitment. Cross-provider block
// height estimates must never stand in for an actual transaction receipt.
export async function confirmDeploymentSignature(connection, signature, commitment, { delay = pause, attempts = 120 } = {}) {
  for (let attempt = 0; attempt < attempts; attempt++) {
    const result = await connection.getSignatureStatuses([signature], { searchTransactionHistory: true });
    const state = result.value[0];
    if (state?.err) return { context: result.context, value: { err: state.err } };
    const level = state?.confirmationStatus || (state?.confirmations === null ? "finalized" : state?.confirmations > 0 ? "confirmed" : "processed");
    if (state && (level === "finalized" || (commitment === "confirmed" && level === "confirmed"))) {
      return { context: result.context, value: { err: null } };
    }
    if (attempt + 1 < attempts) await delay(1000);
  }
  throw new Error("The transaction is not yet verifiably confirmed. Refresh its Solana status before signing again; confirmed data is saved.");
}
