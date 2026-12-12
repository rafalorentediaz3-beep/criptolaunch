import { PublicKey, VersionedTransaction, type Connection, type Keypair } from "@solana/web3.js";
import type { PlayStakeOffer, Ticket } from "../lib/online/protocol.ts";
import { ESCROW_ACCOUNT_SIZE, readEscrow } from "../lib/solana/escrow.ts";
import { MAX_NETWORK_FEE_LAMPORTS } from "../lib/solana/fees.ts";
import { playStakeMessage, readPlayBalance } from "../lib/solana/play-balance.ts";
import { encodeBase58 } from "../lib/solana/signature.ts";

type Draft = {
  transaction: VersionedTransaction; offer: PlayStakeOffer; expiresAt: number;
  submitted?: string; sending: boolean;
};

export async function createPlayBalanceRelay(connection: Connection, payer: Keypair, referee: Keypair, payerReserve: number) {
  const feePayer = payer.publicKey.toBase58();
  const hostReserveLamports = await connection.getMinimumBalanceForRentExemption(ESCROW_ACCOUNT_SIZE, "finalized");
  const drafts = new Map<string, Draft>();
  const key = (ticket: Ticket, owner: string) => `${ticket.matchId}:${owner}`;

  async function confirmFundingSlot(ticket: Ticket, owner: string) {
    if (ticket.referee !== referee.publicKey.toBase58() || ![ticket.host, ticket.guest].includes(owner)
      || Date.now() / 1000 >= ticket.depositDeadline) throw new Error("This stake is unavailable or expired.");
    const state = await readEscrow(connection, ticket, "confirmed");
    if (owner === ticket.host ? state !== null : state?.state !== 0) throw new Error("This stake is already confirmed or unavailable.");
  }

  return {
    feePayer, hostReserveLamports,
    async prepare(ticket: Ticket, owner: string, requestId: string): Promise<PlayStakeOffer> {
      await confirmFundingSlot(ticket, owner);
      const id = key(ticket, owner);
      for (const [name, draft] of drafts) if (!draft.sending && draft.expiresAt < Date.now()) drafts.delete(name);
      if (drafts.get(id)?.submitted || drafts.get(id)?.sending) throw new Error("A stake has been submitted. Check its confirmation before trying again.");
      const [balance, lifetime] = await Promise.all([readPlayBalance(connection, ticket.programId, owner, "confirmed"), connection.getLatestBlockhash("finalized")]);
      if (!balance?.delegate || balance.referee !== ticket.referee) throw new Error("Enable play balance betting in your wallet first.");
      const message = (fee: number) => playStakeMessage(ticket, owner, balance.delegate!, feePayer, lifetime.blockhash, fee);
      const networkFeeLamports = (await connection.getFeeForMessage(message(0), "confirmed")).value;
      if (networkFeeLamports === null || networkFeeLamports > MAX_NETWORK_FEE_LAMPORTS) throw new Error("The network fee is unavailable or exceeds the limit.");
      const reserve = owner === ticket.host ? hostReserveLamports : 0;
      if (balance.lamports < BigInt(ticket.stake) + BigInt(reserve + networkFeeLamports)) throw new Error("Your play balance does not cover the stake, network fee and any account reserve.");
      const transaction = new VersionedTransaction(message(networkFeeLamports));
      const simulation = await connection.simulateTransaction(transaction, { commitment: "confirmed", sigVerify: false });
      if (simulation.value.err) {
        if (ticket.cluster === "localnet") console.warn("Play stake simulation", simulation.value.err, simulation.value.logs);
        throw new Error("Solana could not simulate this stake. Check your balance or deposit directly for this match.");
      }
      const offer = { requestId, matchId: ticket.matchId, owner, delegate: balance.delegate, feePayer, ...lifetime, networkFeeLamports,
        transaction: Buffer.from(transaction.serialize()).toString("base64") };
      drafts.set(id, { offer, transaction, sending: false, expiresAt: Date.now() + 60_000 });
      return offer;
    },
    async submit(ticket: Ticket, owner: string, offerId: string, signature: string) {
      const draft = drafts.get(key(ticket, owner));
      if (!draft || draft.offer.requestId !== offerId || draft.expiresAt < Date.now()) throw new Error("This stake request expired. Try again.");
      if (draft.submitted) return draft.submitted;
      if (draft.sending) throw new Error("A stake is already being submitted.");
      const bytes = Uint8Array.from(Buffer.from(signature, "base64"));
      if (bytes.length !== 64) throw new Error("Invalid play balance signature.");
      const delegate = new PublicKey(draft.offer.delegate);
      const verifyKey = await crypto.subtle.importKey("raw", Uint8Array.from(delegate.toBytes()), "Ed25519", false, ["verify"]);
      if (!await crypto.subtle.verify("Ed25519", verifyKey, bytes, Uint8Array.from(draft.transaction.message.serialize()))) throw new Error("The browser signature is invalid.");
      if (draft.sending || drafts.get(key(ticket, owner)) !== draft) throw new Error("This stake request was replaced. Try again.");
      draft.sending = true;
      try {
        await confirmFundingSlot(ticket, owner);
        if (await connection.getBalance(payer.publicKey, "confirmed") < payerReserve + draft.offer.networkFeeLamports) throw new Error("The fee payer is temporarily unavailable. You can deposit directly for this match.");
        draft.transaction.addSignature(delegate, bytes);
        draft.transaction.sign([payer, referee]);
        const simulation = await connection.simulateTransaction(draft.transaction, { commitment: "confirmed", sigVerify: true });
        if (simulation.value.err) throw new Error("This stake no longer passes Solana simulation. Check your play balance and try again.");
        const expected = encodeBase58(draft.transaction.signatures[0]);
        const returned = await connection.sendRawTransaction(draft.transaction.serialize(), { preflightCommitment: "confirmed", skipPreflight: false, maxRetries: 3 });
        if (returned !== expected) throw new Error("Solana returned a different transaction signature.");
        draft.submitted = expected;
        return expected;
      } finally { draft.sending = false; }
    },
  };
}
