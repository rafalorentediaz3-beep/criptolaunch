import { mkdir, writeFile } from "node:fs/promises";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { availableParallelism } from "node:os";
import { createInterface } from "node:readline/promises";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { Keypair } from "@solana/web3.js";

const availableDir = fileURLToPath(new URL("../cas-sin-usar/", import.meta.url));
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]*$/;

if (!isMainThread) {
  const { prefix, suffix, count, shared: sharedBuffer } = workerData;
  const shared = new Int32Array(sharedBuffer);
  let attempts = 0;
  let reportedAttempts = 0;

  while (Atomics.load(shared, 0) < count) {
    const keypair = Keypair.generate();
    const address = keypair.publicKey.toBase58();
    attempts++;

    if (address.startsWith(prefix) && address.endsWith(suffix)) {
      const slot = Atomics.add(shared, 0, 1);
      if (slot < count) {
        parentPort.postMessage({ type: "match", address, secretKey: Array.from(keypair.secretKey) });
      }
    }

    if (attempts - reportedAttempts >= 250_000) {
      parentPort.postMessage({ type: "progress", attempts });
      reportedAttempts = attempts;
    }
  }
} else {
  async function promptForSettings() {
    const args = process.argv.slice(2);
    let count = args[0] === undefined ? undefined : Number(args[0]);
    let prefix = args[1];
    let suffix = args[2];
    const readline = createInterface({ input: process.stdin, output: process.stdout });

    try {
      if (prefix === undefined) prefix = await readline.question("Prefijo de la CA (opcional): ");
      if (suffix === undefined) suffix = await readline.question("Sufijo de la CA (opcional): ");
      if (count === undefined) {
        const answer = await readline.question("¿Cuántas CAs quieres generar? [1]: ");
        count = answer.trim() ? Number(answer) : 1;
      }
    } finally {
      readline.close();
    }

    prefix = prefix.trim();
    suffix = suffix.trim();
    if (!Number.isInteger(count) || count < 1 || count > 100) {
      throw new Error("La cantidad debe ser un número entero entre 1 y 100.");
    }
    if (!BASE58.test(prefix) || !BASE58.test(suffix)) {
      throw new Error("El prefijo y el sufijo solo pueden usar caracteres Base58: 123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz.");
    }
    if (prefix.length + suffix.length > 42) {
      throw new Error("El prefijo y el sufijo juntos deben tener 42 caracteres o menos.");
    }
    return { count, prefix, suffix };
  }

  async function grindVanityKeypairs({ count, prefix, suffix }) {
    if (!prefix && !suffix) {
      return Array.from({ length: count }, () => {
        const keypair = Keypair.generate();
        return { address: keypair.publicKey.toBase58(), secretKey: Array.from(keypair.secretKey) };
      });
    }

    const expectedTries = 58 ** (prefix.length + suffix.length);
    console.log(`Búsqueda vanity: ~${expectedTries.toLocaleString("es-ES")} intentos esperados por CA; ${count} CA(s).`);
    if (expectedTries * count > 10_000_000) {
      const readline = createInterface({ input: process.stdin, output: process.stdout });
      const answer = await readline.question("Puede tardar bastante y usará CPU. ¿Continuar? [s/N]: ");
      readline.close();
      if (!/^s[ií]?$/i.test(answer.trim())) throw new Error("Búsqueda cancelada.");
    }

    const logicalCores = availableParallelism();
    const workerCount = Math.max(1, Math.floor(logicalCores * 0.75));
    console.log(`Usando ${workerCount} de ${logicalCores} procesadores lógicos (~75%).`);
    const shared = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
    const workers = Array.from({ length: workerCount }, () => new Worker(new URL(import.meta.url), {
      workerData: { prefix, suffix, count, shared: shared.buffer },
    }));
    const attemptsByWorker = new Array(workerCount).fill(0);
    const matches = [];

    return new Promise((resolve, reject) => {
      let done = false;
      let lastProgressAt = 0;
      const finish = async error => {
        if (done) return;
        done = true;
        await Promise.all(workers.map(worker => worker.terminate()));
        if (error) reject(error);
        else resolve(matches);
      };

      workers.forEach((worker, index) => {
        worker.on("message", message => {
          if (done) return;
          if (message.type === "match") {
            matches.push({ address: message.address, secretKey: message.secretKey });
            if (matches.length === count) void finish();
          } else if (message.type === "progress") {
            attemptsByWorker[index] = message.attempts;
            const now = Date.now();
            if (now - lastProgressAt > 1000) {
              const attempts = attemptsByWorker.reduce((sum, value) => sum + value, 0);
              process.stdout.write(`\rBuscando… ${attempts.toLocaleString("es-ES")} intentos`);
              lastProgressAt = now;
            }
          }
        });
        worker.on("error", error => void finish(error));
        worker.on("exit", code => {
          if (!done && code !== 0) void finish(new Error(`Un trabajador de búsqueda terminó con código ${code}.`));
        });
      });
    });
  }

  async function main() {
    const settings = await promptForSettings();
    const matches = await grindVanityKeypairs(settings);
    if (settings.prefix || settings.suffix) process.stdout.write("\n");

    await mkdir(availableDir, { recursive: true });
    const batch = new Date().toISOString().replace(/[-:TZ.]/g, "");
    const batchId = `${batch}-${randomBytes(2).toString("hex")}`;

    for (let index = 0; index < matches.length; index++) {
      const match = matches[index];
      const filename = `custom-ca-${batchId}-${String(index + 1).padStart(3, "0")}.json`;
      const path = join(availableDir, filename);
      const contents = `${JSON.stringify(match.secretKey)}\n`;
      await writeFile(path, contents, { encoding: "utf8", flag: "wx", mode: 0o600 });
      console.log(`${match.address}  -> cas-sin-usar/${filename}`);
    }

    console.log(`Generadas ${matches.length} CA(s). Los archivos contienen claves privadas; no los compartas.`);
  }

  main().catch(error => {
    console.error(error.message || "No se pudieron generar las CAs.");
    process.exitCode = 1;
  });
}
