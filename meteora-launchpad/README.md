# Curve Studio

Local Meteora Dynamic Bonding Curve launchpad. Run on Node.js 24:

```sh
npm ci
npm start
```

Open http://localhost:4310 with the Phantom browser extension. The app reads the configured Meteora DBC account on Solana Mainnet and makes a pool transaction for a new mint. Phantom asks the wallet owner to approve the transaction. Launch creation and network costs can spend real SOL.

Copy `.env.example` to `.env` to use your own Mainnet RPC or enable image and metadata uploads with a Pinata JWT. Without Pinata, supply an existing public HTTPS or IPFS URL to a token metadata JSON file. When you use an existing JSON file, its image, description and social links come from that file.

The app stays on the loopback interface and uses a single creator wallet. The launch transaction does not include token purchases.

The connected Dev Wallet pays for launches. The fees panel shows trading fees for this DBC configuration and prepares claims for the connected pool creator or the configuration's designated fee claimer. You can enter a DBC pool address when your RPC cannot list pools. Migrated DAMM fees are handled separately by Meteora.

## Cloudflare R2 and token metadata

1. Create a dedicated R2 bucket and attach a public HTTPS domain to it. An `r2.dev` URL works for development.
2. Create a Cloudflare API token with the Workers R2 Storage Bucket Item Write permission. Set `R2_ACCOUNT_ID`, `R2_BUCKET`, `R2_API_TOKEN` and `R2_PUBLIC_URL` in the local `.env`, then restart the app.
3. Enter the website, X and Telegram as full HTTPS URLs and select an image. Review uploads the image and JSON to R2. The JSON includes the image URL and the social links in its public fields. The review dialog links to the JSON.
4. Approve the transaction in Phantom. Meteora records the metadata URL on-chain, where indexers such as Axiom can discover it. The launchpad does not control Axiom's indexing, caching or display of individual fields.

## Custom CA keypair queue

Put the generated Solana mint keypair JSON files in `cas-sin-usar/`. Each file
must be a JSON array with 64 secret-key bytes, such as a keypair file generated
by Solana CLI. The launchpad takes `.json` files in alphabetical filename order
and partially signs the launch with the first file. After Mainnet confirms the
launch, it moves that file to `cas-usados/`. If a filename already exists there,
the archived copy gets a numeric suffix. Keep these files private; `.gitignore`
excludes them from Git. If `cas-sin-usar/` has no usable keypair files, the app
generates a fresh mint unless the directory contains only password-encrypted
`.encrypted.json` files, in which case it asks for a usable keypair instead.

Generate compatible files locally from this project directory with
`npm run custom-ca:generate`. The script asks for an optional Base58 prefix,
suffix and quantity, then saves matching keypairs to `cas-sin-usar/`. It prints
public addresses only. Search work grows exponentially with the number of
requested prefix/suffix characters. Password-encrypted files ending in
`.encrypted.json` are ignored by the launch queue.
