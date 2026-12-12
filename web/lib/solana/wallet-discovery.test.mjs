import {test} from "node:test";
import assert from "node:assert/strict";
import {Keypair,PublicKey,TransactionInstruction,TransactionMessage,VersionedTransaction} from "@solana/web3.js";
import {discoverSolanaWallets,compatibleSolanaWallet} from "./wallet-discovery.ts";

function provider(rawSignature=false) {
  const key=Keypair.generate(),events=new Map();
  const object={publicKey:null,options:null,on:(event,callback)=>events.set(event,callback),
    async connect(options){this.options=options;this.publicKey=key.publicKey;return rawSignature?undefined:{publicKey:this.publicKey};},
    async disconnect(){this.publicKey=null;events.get("disconnect")?.();},
    async signMessage(){const signature=new Uint8Array(64).fill(7);return rawSignature?signature:{signature};},
    async signTransaction(tx){tx.sign([key]);return tx;}};
  return {object,key,events};
}
for(const name of ["Phantom","Solflare","Backpack"]) test(`${name} injected connection, message signing, co-signed transactions and account changes work`,async()=>{
  const {object,key,events}=provider(name==="Solflare");
  const browser=name==="Phantom"?{phantom:{solana:object}}:name==="Solflare"?{solflare:object}:{backpack:object};
  const [wallet]=discoverSolanaWallets([],browser);
  assert.equal(wallet.name,name);assert.equal(compatibleSolanaWallet(wallet),true);
  const result=await wallet.features["standard:connect"].connect({silent:true});
  assert.deepEqual(object.options,{onlyIfTrusted:true});assert.equal(result.accounts[0].address,key.publicKey.toBase58());
  const message=new Uint8Array([1,2,3]);const [signed]=await wallet.features["solana:signMessage"].signMessage({account:result.accounts[0],message});
  assert.deepEqual(signed.signedMessage,message);assert.equal(signed.signature.length,64);
  const referee=Keypair.generate();
  const tx=new VersionedTransaction(new TransactionMessage({payerKey:key.publicKey,recentBlockhash:Keypair.generate().publicKey.toBase58(),instructions:[new TransactionInstruction({programId:PublicKey.default,keys:[{pubkey:referee.publicKey,isSigner:true,isWritable:false}],data:Buffer.alloc(0)})]}).compileToV0Message());
  tx.sign([referee]);const partial=tx.signatures[1].slice();
  const [output]=await wallet.features["solana:signTransaction"].signTransaction({account:result.accounts[0],transaction:tx.serialize()});
  const final=VersionedTransaction.deserialize(output.signedTransaction);assert.deepEqual(final.signatures[1],partial);assert.ok(final.signatures[0].some(byte=>byte!==0));
  const changed=Keypair.generate().publicKey;object.publicKey=changed;events.get("accountChanged")(changed);assert.equal(wallet.accounts[0].address,changed.toBase58());
  await wallet.features["standard:disconnect"].disconnect();assert.equal(wallet.accounts.length,0);
  assert.equal(discoverSolanaWallets([],browser)[0],wallet);
});
test("Wallet Standard wallets stay available, duplicates merge and injected signing can replace send-only discovery",()=>{
  const {object}=provider();const [phantom]=discoverSolanaWallets([],{phantom:{solana:object}});
  const standard={...phantom,name:"Phantom"};
  assert.equal(discoverSolanaWallets([standard],{phantom:{solana:object}})[0],standard);
  const sendOnly={...standard,features:{...standard.features,"solana:signAndSendTransaction":{supportedTransactionVersions:[0]}}};delete sendOnly.features["solana:signTransaction"];
  assert.equal(discoverSolanaWallets([sendOnly],{phantom:{solana:object}})[0],phantom);
  for(const name of ["MetaMask","Trust Wallet","Any compatible Solana wallet"]) assert.equal(discoverSolanaWallets([{...standard,name}],{})[0].name,name);
  assert.equal(discoverSolanaWallets([{...standard,chains:["eip155:1"]}],{}).length,0);
});
