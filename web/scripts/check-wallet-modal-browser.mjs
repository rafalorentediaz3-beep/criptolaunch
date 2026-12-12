import assert from "node:assert/strict";
import {Keypair, PublicKey} from "@solana/web3.js";
import {writeFile} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
const cdp=process.env.SOCCER_CHECK_CDP||"http://127.0.0.1:9241",url=process.env.SOCCER_CHECK_URL||"http://127.0.0.1:3107";
const target=await(await fetch(`${cdp}/json/new?about:blank`,{method:"PUT"})).json();
const socket=new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve,reject)=>{socket.onopen=resolve;socket.onerror=reject;});
let sequence=0;const pending=new Map();
socket.onmessage=event=>{const m=JSON.parse(event.data),p=pending.get(m.id);if(p){pending.delete(m.id);m.error?p.reject(new Error(m.error.message)):p.resolve(m.result);}};
const send=(method,params={})=>new Promise((resolve,reject)=>{const id=++sequence;pending.set(id,{resolve,reject});socket.send(JSON.stringify({id,method,params}));});
const evaluate=async expression=>{const r=await send("Runtime.evaluate",{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw new Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value;};
const wait=async expression=>{for(let i=0;i<150;i++){if(await evaluate(`Boolean(${expression})`))return;await new Promise(r=>setTimeout(r,100));}throw new Error(expression);};
try {
  const key=Keypair.generate().publicKey.toBase58();
  const program = new PublicKey("8gbAH18mKiaQwghgDNXDXLKadL3ZiYBbF4ianpftQtn3");
  const matchId = Buffer.alloc(32, 123);
  const accountData = Buffer.alloc(203);
  const [escrow,bump] = PublicKey.findProgramAddressSync([Buffer.from("match"), new PublicKey(key).toBuffer(), matchId], program);
  Buffer.from([41,253,245,149,7,243,203,139]).copy(accountData);
  matchId.copy(accountData,8);
  new PublicKey(key).toBuffer().copy(accountData,40);
  Keypair.generate().publicKey.toBuffer().copy(accountData,72);
  Keypair.generate().publicKey.toBuffer().copy(accountData,104);
  accountData.writeBigUInt64LE(1_250_000_000n,136);
  accountData[169] = bump;
  const mockEscrow = {pubkey:escrow.toBase58(),account:{data:[accountData.toString("base64"),"base64"],owner:program.toBase58(),lamports:1_202_000_000,executable:false,rentEpoch:0}};
  await send("Page.enable");
  await send("Page.addScriptToEvaluateOnNewDocument",{source:`{
    const nativeFetch = window.fetch.bind(window);
    window.testDeposits = "funded";
    window.personalBalanceReads = 0;
    window.fetch = async (input, init) => {
      let request;
      try { request = JSON.parse(init?.body); } catch {}
      const reply = (result) => new Response(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }), { headers: { "Content-Type": "application/json" } });
      if (request?.method === "getGenesisHash") return reply("5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d");
      if (request?.method === "getBalance") {
        window.personalBalanceReads++;
        throw new Error("Personal wallet balance must not be requested.");
      }
      if (request?.method === "getProgramAccounts") {
        const filter = request.params[1].filters.find(item => item.memcmp)?.memcmp;
        if (request.params[0] !== ${JSON.stringify(program.toBase58())} || filter?.bytes !== ${JSON.stringify(key)}) throw new Error("Unexpected escrow lookup.");
        if (window.testDeposits === "error") return reply([{...(${JSON.stringify(mockEscrow)}),account:{...(${JSON.stringify(mockEscrow.account)}),lamports:0}}]);
        return reply(window.testDeposits === "funded" && filter.offset === 40 ? [${JSON.stringify(mockEscrow)}] : []);
      }
      return nativeFetch(input, init);
    };
    localStorage.removeItem('cabezones:solana-wallet');
    window.phantom={solana:{publicKey:null,on(){},async connect(){this.publicKey={toBase58:()=>${JSON.stringify(key)}};return{publicKey:this.publicKey}},async disconnect(){this.publicKey=null},async signMessage(){throw Error('No signatures in this check')},async signTransaction(){throw Error('No transactions in this check')}}};
  }`});
  await send("Emulation.setDeviceMetricsOverride",{width:1280,height:1000,deviceScaleFactor:1,mobile:false});await send("Page.navigate",{url});
  await wait("document.querySelector('.wallet-trigger')&&Object.keys(document.querySelector('.wallet-trigger')).some(k=>k.startsWith('__reactProps'))");
  assert.equal(await evaluate("getComputedStyle(document.body).backgroundColor"),"rgb(244, 247, 245)");
  await evaluate("document.querySelector('.wallet-trigger').click()");await wait("document.querySelector('button[data-wallet-name=Phantom]')");
  assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-wallet-name]')].map(n=>n.dataset.walletName)"),["Phantom","MetaMask","Solflare","Backpack","Trust Wallet"]);
  assert.equal(await evaluate("document.querySelector('[data-wallet-name=Solflare]').tagName"),"A");
  await evaluate("document.querySelector('button[data-wallet-name=Phantom]').click()");await wait("!document.querySelector('[role=dialog]')");
  await wait("document.querySelector('.header-sol-balance').textContent.includes('1.20 SOL')");
  assert.ok(await evaluate("document.querySelector('.header-sol-balance').getBoundingClientRect().right < document.querySelector('.header-wallet .wallet-trigger').getBoundingClientRect().left"));
  await evaluate("document.querySelector('.wallet-trigger').click()");await wait("document.querySelector('.wallet-account')");
  assert.equal(await evaluate("document.querySelector('.wallet-account strong').textContent"),"Phantom");
  assert.ok(await evaluate("document.querySelector('.wallet-balance-row').textContent.includes('1.20 SOL')"));
  await evaluate("[...document.querySelectorAll('.wallet-funds-actions button')].find(b=>b.textContent==='Deposit SOL').click()");
  await wait("document.querySelector('.wallet-funds-panel a')?.textContent === 'Open SOL matches'");
  await evaluate("[...document.querySelectorAll('.wallet-funds-actions button')].find(b=>b.textContent==='Withdraw SOL').click()");
  await wait("document.querySelector('.wallet-funds-panel .deposit-recovery[open]')");
  await evaluate("window.testDeposits = 'empty'; document.querySelector('.wallet-balance-row button').click()");
  await wait("document.querySelector('.wallet-balance-row strong').textContent === '0.00 SOL'");
  await evaluate("window.testDeposits = 'error'; document.querySelector('.wallet-balance-row button').click()");
  await wait("document.querySelector('.wallet-balance-row strong').textContent === 'Deposits unavailable'");
  assert.equal(await evaluate("window.personalBalanceReads"),0);
  await evaluate("localStorage.setItem('cabezones:solana-wallet','MetaMask'); window.dispatchEvent(new Event('focus')); undefined");
  await new Promise(resolve=>setTimeout(resolve,500));
  assert.equal(await evaluate("document.querySelector('.wallet-account strong').textContent"),"Phantom","A focus refresh must not replace a manually selected wallet with another tab's preference");
  await evaluate("[...document.querySelectorAll('button')].find(b=>b.textContent==='Change wallet').click()");await wait("document.querySelectorAll('[data-wallet-name]').length===5");
  for(const [label,width,mobile] of [["desktop",1280,false],["mobile",390,true],["small",320,true]]) {
    await send("Emulation.setDeviceMetricsOverride",{width,height:mobile?844:1000,deviceScaleFactor:1,mobile});
    assert.equal(await evaluate("document.documentElement.scrollWidth<=innerWidth"),true);
    const shot=await send("Page.captureScreenshot",{format:"png"});await writeFile(join(tmpdir(),`head-football-wallet-${label}.png`),Buffer.from(shot.data,"base64"));
  }
  console.log("PASS: light page; five clear wallet choices; detected Phantom connects; Change wallet reopens choices; desktop/mobile fit; no signatures or transactions requested");
} finally {socket.close();await fetch(`${cdp}/json/close/${target.id}`);}
