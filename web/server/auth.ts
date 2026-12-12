import { randomBytes } from "node:crypto";
import { PublicKey } from "@solana/web3.js";
import { createSignInMessageText, verifySignIn } from "@solana/wallet-standard-util";
import { address as solanaAddress } from "@solana/addresses";
import { assertOffchainMessageV1Equal, getOffchainMessageDecoder, verifyOffchainMessageEnvelope, type OffchainMessageBytes } from "@solana/offchain-messages";
import type { SolanaSignInInput, SolanaSignInOutput } from "@solana/wallet-standard-features";

export class WalletAuth {
  readonly now: () => number;
  challenges = new Map<string, { input: SolanaSignInInput; expires: number; address: string }>();
  sessions = new Map<string, { address: string; origin: string; expires: number }>();
  constructor(now: () => number = Date.now) { this.now = now; }

  challenge(connection: string, address: string, origin: string, chainId: string,
    statement = "Sign in to Football Heads to play online. This signature does not transfer SOL or authorize wagers.") {
    if (new PublicKey(address).toBase58() !== address || !PublicKey.isOnCurve(new PublicKey(address).toBytes())) throw new Error("Invalid wallet.");
    const issued = this.now();
    const input: SolanaSignInInput = {
      domain: new URL(origin).host, address, uri: origin, version: "1", chainId,
      statement,
      nonce: randomBytes(24).toString("hex"), issuedAt: new Date(issued).toISOString(),
      expirationTime: new Date(issued + 120_000).toISOString(),
    };
    this.challenges.set(connection, { input, expires: issued + 120_000, address });
    return input;
  }

  async verify(connection: string, origin: string, address: string, signedMessage: number[], signature: number[], format?: SolanaSignInOutput["signedMessageFormat"]) {
    const challenge = this.challenges.get(connection);
    this.challenges.delete(connection); // Consume once, including failed attempts.
    if (!challenge || challenge.expires <= this.now() || address !== challenge.address || challenge.input.uri !== origin) throw new Error("The sign-in request has expired.");
    if (signature.length !== 64 || signedMessage.length > 4096 || ![...signature, ...signedMessage].every((byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255)) throw new Error("Invalid signature.");
    const output: SolanaSignInOutput = {
      account: { address, publicKey: new PublicKey(address).toBytes(), chains: [], features: [] },
      signedMessage: Uint8Array.from(signedMessage), signature: Uint8Array.from(signature),
      signatureType: "ed25519", ...(format ? { signedMessageFormat: format } : {}),
    };
    if (format) {
      if (format.kind !== "offchainMessage" || format.messageVersion !== 1) throw new Error("Unsupported signature format.");
      // Lengths are checked above; the SDK validates the format and signature.
      const content = output.signedMessage as unknown as OffchainMessageBytes;
      const decoded = getOffchainMessageDecoder().decode(content);
      if (decoded.version !== 1) throw new Error("Unsupported signature version.");
      assertOffchainMessageV1Equal(decoded, { version: 1, requiredSignatories: [{ address: solanaAddress(address) }],
        content: createSignInMessageText({ ...challenge.input, domain: new URL(origin).host, address }) });
      const signatures = { [solanaAddress(address)]: output.signature } as unknown as Parameters<typeof verifyOffchainMessageEnvelope>[0]["signatures"];
      await verifyOffchainMessageEnvelope({ content, signatures });
    } else if (!verifySignIn(challenge.input, output)) throw new Error("The signature does not match this wallet or domain.");
    const token = randomBytes(32).toString("hex");
    this.sessions.set(token, { address, origin, expires: this.now() + 3_600_000 });
    return token;
  }

  resume(token: string, address: string, origin: string) {
    const session = this.sessions.get(token);
    if (!session || session.expires <= this.now() || session.address !== address || session.origin !== origin) throw new Error("Sign in again with your wallet.");
    return session.address;
  }

  prune() {
    for (const [id, item] of this.challenges) if (item.expires <= this.now()) this.challenges.delete(id);
    for (const [id, item] of this.sessions) if (item.expires <= this.now()) this.sessions.delete(id);
  }
  revoke(address: string, origin: string) {
    for (const [token, session] of this.sessions) if (session.address === address && session.origin === origin) this.sessions.delete(token);
  }
}
