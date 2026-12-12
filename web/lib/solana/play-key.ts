import { PublicKey } from "@solana/web3.js";

type PlayKey = { address: string; privateKey: CryptoKey };

async function keyStore<T>(mode: IDBTransactionMode, use: (store: IDBObjectStore) => IDBRequest<T>) {
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("football-heads-play-keys", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("keys");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = database.transaction("keys", mode);
      const request = use(transaction.objectStore("keys"));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(request.error || transaction.error);
    });
  } finally { database.close(); }
}

export async function browserPlayKey(scope: string, create = false): Promise<PlayKey | null> {
  const existing = await keyStore<PlayKey | undefined>("readonly", store => store.get(scope));
  if (existing || !create) return existing || null;
  const pair = await crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"]);
  const publicBytes = await crypto.subtle.exportKey("raw", pair.publicKey);
  const entry = { address: new PublicKey(new Uint8Array(publicBytes)).toBase58(), privateKey: pair.privateKey };
  try {
    await keyStore("readwrite", store => store.add(entry, scope));
    return entry;
  } catch (error) {
    if (!(error instanceof DOMException) || error.name !== "ConstraintError") throw error;
    return keyStore<PlayKey>("readonly", store => store.get(scope));
  }
}
