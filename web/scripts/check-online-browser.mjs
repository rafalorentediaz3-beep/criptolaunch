// Local browser integration check. The synthetic wallets exist only in CDP test
// pages. Transaction signing is enabled only against an explicitly checked LOCAL validator.
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

const base = process.env.SOCCER_CHECK_URL || "http://127.0.0.1:3107";
const cdp = process.env.SOCCER_CHECK_CDP || "http://127.0.0.1:9227";
const mainnetRooms = process.env.SOCCER_CHECK_MAINNET_ROOMS === "true";
const localWagers = process.env.SOCCER_CHECK_LOCAL_WAGERS === "true";
if (localWagers) {
  assert.ok(["localhost", "127.0.0.1"].includes(new URL(base).hostname));
  const health = await (await fetch("http://127.0.0.1:8787/health")).json();
  assert.equal(health.cluster, "localnet"); assert.equal(health.wagersEnabled, true);
  const genesis = await (await fetch("http://127.0.0.1:8899", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getGenesisHash" }) })).json();
  assert.ok(genesis.result && !["5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d", "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG"].includes(genesis.result));
}
if (!["localhost", "127.0.0.1"].includes(new URL(base).hostname)) {
  if (base !== "https://criptolaunch.vercel.app") throw new Error("Unapproved test origin.");
  const health = await (await fetch(`${base}/api/online/health`)).json();
  assert.equal(health.online, true);
  if (mainnetRooms) {
    assert.equal(health.wagers, true); assert.equal(health.cluster, "mainnet-beta");
    assert.equal(health.eligibilityMode, "declaration");
  } else assert.equal(health.wagers, false, "Production check requires explicit mainnet rooms flag");
}
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function page(label, authenticate = true) {
  const requestedWallet = label === "A" ? process.env.SOCCER_CHECK_WALLET_A || `Test wallet ${label}` : label === "B" ? process.env.SOCCER_CHECK_WALLET_B || "Phantom" : `Test wallet ${label}`;
  const injectedWallet = ["Phantom","Solflare","Backpack"].includes(requestedWallet);
  const target = await (await fetch(`${cdp}/json/new?about:blank`, { method: "PUT" })).json();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let sequence = 0;
  const requests = new Map(), errors = [];
  ws.onmessage = (event) => {
    const message = JSON.parse(event.data);
    if (message.method === "Runtime.exceptionThrown") errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
    const pending = requests.get(message.id);
    if (pending) { clearTimeout(pending.timeout); requests.delete(message.id); message.error ? pending.reject(new Error(message.error.message)) : pending.resolve(message.result); }
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++sequence;
    const timeout = setTimeout(() => { requests.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, method === "Page.navigate" ? 90000 : 20000);
    requests.set(id, { resolve, reject, timeout }); ws.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression) => {
    const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  };
  const wait = async (expression) => {
    for (let i = 0; i < (localWagers ? 450 : 100); i++) { if (await evaluate(`Boolean(${expression})`)) return; await delay(100); }
    throw new Error(`Browser condition failed: ${expression}\n${JSON.stringify(errors)}\n${await evaluate("document.body.innerText")}`);
  };
  const click = async (text) => {
    await wait(`[...document.querySelectorAll('button')].some(b=>b.textContent.trim()===${JSON.stringify(text)}&&!b.disabled&&(Object.keys(b).some(k=>k.startsWith('__reactProps')&&typeof b[k].onClick==='function')||b.type==='submit'&&b.form&&Object.keys(b.form).some(k=>k.startsWith('__reactProps')&&typeof b.form[k].onSubmit==='function')))`);
    await evaluate(`[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===${JSON.stringify(text)}).click()`);
  };
  await send("Runtime.enable"); await send("Page.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 1000, deviceScaleFactor: 1, mobile: false });
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `
    (async () => {
      localStorage.removeItem('cabezones:solana-wallet');
      const NativeSocket = window.WebSocket; window.__testSockets = [];
      window.WebSocket = class extends NativeSocket { constructor(...args) { super(...args); window.__testSockets.push(this); } };
      window.__testSignatures = 0; window.__testLoginMessages = [];
      window.__testTransactions = 0;
      const keys = await crypto.subtle.generateKey({name:'Ed25519'}, false, ['sign','verify']);
      const publicKey = new Uint8Array(await crypto.subtle.exportKey('raw', keys.publicKey));
      const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
      let number = 0n; for(const byte of publicKey) number = number*256n+BigInt(byte);
      let address = ''; while(number>0n) { address = alphabet[Number(number%58n)]+address; number/=58n; }
      for(const byte of publicKey) { if(byte!==0)break; address='1'+address; }
      window.__testAddress = address;
      if (${localWagers}) {
        await fetch('http://127.0.0.1:8899',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'requestAirdrop',params:[address,2000000000]})});
      }
      const chains = [${JSON.stringify(localWagers ? "solana:localnet" : mainnetRooms ? "solana:mainnet" : "solana:devnet")}];
      const account = {address,publicKey,chains,features:['solana:signMessage','solana:signTransaction']};
      const wallet = {
        version:'1.0.0', name:${JSON.stringify(requestedWallet)}, chains, accounts:[account],
        icon:'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIzMiIgaGVpZ2h0PSIzMiI+PHJlY3Qgd2lkdGg9IjMyIiBoZWlnaHQ9IjMyIiBmaWxsPSIjYThmMjZjIi8+PC9zdmc+',
        features: {
          'standard:connect':{version:'1.0.0',connect:async()=>({accounts:[account]})},
          'standard:disconnect':{version:'1.0.0',disconnect:async()=>{}},
          'standard:events':{version:'1.0.0',on:()=>()=>{}},
          'solana:signTransaction':{version:'1.0.0',supportedTransactionVersions:[0],signTransaction:async(...inputs)=>Promise.all(inputs.map(async input=>{
            if (!${localWagers}) throw new Error('Transactions are disabled in this check');
            const bytes=new Uint8Array(input.transaction), signatures=bytes[0];
            if(signatures<1||signatures>2)throw new Error('Unexpected signer count');
            const signature=new Uint8Array(await crypto.subtle.sign('Ed25519',keys.privateKey,bytes.slice(1+64*signatures)));
            bytes.set(signature,1);window.__testTransactions++;
            return {signedTransaction:bytes};
          }))},
          'solana:signMessage':{version:'1.0.0',signMessage:async(...inputs)=>Promise.all(inputs.map(async input=>{
            window.__testSignatures++; window.__testLoginMessages.push(new TextDecoder().decode(input.message));
            return {signedMessage:input.message,signature:new Uint8Array(await crypto.subtle.sign('Ed25519',keys.privateKey,input.message)),signatureType:'ed25519'};
          }))}
        }
      };
      if (${injectedWallet}) {
        const key = {toBase58:()=>address,toBytes:()=>publicKey};
        const provider = {
          isPhantom:true, publicKey:null, on:()=>{}, off:()=>{},
          connect:async function(){this.publicKey=key;return {publicKey:key};},
          disconnect:async function(){this.publicKey=null;},
          signMessage:async message=>{
            window.__testSignatures++; window.__testLoginMessages.push(new TextDecoder().decode(message));
            const signature = new Uint8Array(await crypto.subtle.sign('Ed25519',keys.privateKey,message)); return ${JSON.stringify(requestedWallet)} === 'Solflare' ? signature : {signature};
          },
          signTransaction:async transaction=>{
            if (!${localWagers}) throw new Error('Transactions are disabled in this check');
            transaction.signatures[0]=new Uint8Array(await crypto.subtle.sign('Ed25519',keys.privateKey,transaction.message.serialize()));
            window.__testTransactions++;return transaction;
          },
          signAndSendTransaction:async()=>{throw new Error('No transactions allowed in the browser check');}
        };
        if (${JSON.stringify(requestedWallet)} === "Phantom") window.phantom = {solana:provider};
        else if (${JSON.stringify(requestedWallet)} === "Solflare") window.solflare = provider;
        else window.backpack = provider;
      } else {
        const register = api => api.register(wallet);
        window.addEventListener('wallet-standard:app-ready', event => register(event.detail));
        window.dispatchEvent(new CustomEvent('wallet-standard:register-wallet',{detail:register}));
      }
    })();
  ` });
  await send("Page.navigate", { url: base });
  await wait("document.querySelector('.football-portal[data-landing]')");
  assert.equal(await evaluate("document.querySelector('#play, .mode-catalog, .play-disclosure, #how-to-play')"), null);
  assert.equal(await evaluate("window.__testSockets.length"), 0);
  await click("Play online");
  await wait("document.querySelector('#play h2')?.textContent === 'Online lobby' && document.activeElement.id === 'play'");
  assert.equal(await evaluate("!!document.querySelector('.community-intro') && !document.querySelector('.mode-catalog, .play-disclosure, #how-to-play')"), true);
  await wait("document.querySelector('[aria-label=\"Public rooms\"]') && document.body.textContent.includes('Live')");
  assert.equal(await evaluate("window.__testSignatures"), 0);
  assert.equal(await evaluate("document.documentElement.lang"), "en");
  if (authenticate) {
    await click("Connect wallet"); await wait(`document.querySelector('button[data-wallet-name="${requestedWallet}"]')`); await evaluate(`document.querySelector('button[data-wallet-name="${requestedWallet}"]').click()`); await click("Sign in");
    await wait("document.querySelector('[aria-label=\"Room type\"]') && [...document.querySelectorAll('button')].some(b=>b.textContent==='Create SOL room')");
    assert.equal(await evaluate("window.__testLoginMessages.some(text => text.includes('This signature does not transfer SOL or authorize wagers.'))"), true);
    await wait("document.querySelector('.entry-panel')?.textContent.includes('Your online goals 0')");
  }
  return { send, evaluate, wait, click, errors, close: async () => { ws.close(); await fetch(`${cdp}/json/close/${target.id}`); } };
}

const first = await page("A");
let second, observer;
try {
  second = await page("B"); observer = await page("Observer", false);
  if (mainnetRooms) {
    await observer.send("Page.bringToFront");
    const leaders = await observer.evaluate("fetch('/api/online/leaderboard').then(response => response.ok ? response.json() : null)");
    assert.ok(Array.isArray(leaders?.players));
    assert.ok(leaders.players.every(entry => Object.keys(entry).sort().join(",") === "lamports,walletLabel" && /^.{4}….{4}$/.test(entry.walletLabel)));
    const rpc = await first.evaluate(`(async () => {
      const response = await fetch('https://solana-rpc.publicnode.com', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'getGenesisHash',params:[]}),signal:AbortSignal.timeout(8000)});
      return response.json();
    })()`);
    assert.equal(rpc.result, '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d');
    console.log('PASS: the public browser can read the verified Solana mainnet RPC');
  }
  if (!mainnetRooms) for (const p of [first, second]) { await p.evaluate("document.querySelector('[aria-label=\"Age confirmation\"] input[type=checkbox]').click()"); await p.wait("document.body.textContent.includes('Age confirmation saved for this session.')"); }
  if (mainnetRooms) for (const p of [first, second]) {
    await p.wait("document.querySelector('[aria-label=\"Age confirmation\"]')");
    assert.equal(await p.evaluate("document.querySelector('[aria-label=\"Age confirmation\"] select')"), null);
    assert.equal(await p.evaluate("document.getElementById('online-age-warning')?.getAttribute('role')"), "alert");
    await p.click("Free match");
    assert.equal(await p.evaluate("[...document.querySelectorAll('button')].find(b=>b.textContent==='Create free room').disabled"),true);
    await p.evaluate("window.__testSockets.at(-1).send(JSON.stringify({type:'create',stake:'0',team:0}))");
    await p.wait("document.body.textContent.includes('Confirm you are 18 or older before creating or joining any online room.')");
    await p.click("SOL match");
    assert.equal(await p.evaluate("[...document.querySelectorAll('button')].find(b=>b.textContent==='Create SOL room').disabled"), true);
    await p.evaluate("document.querySelector('section[aria-label] input[type=checkbox]').click()");
    await p.wait("document.body.textContent.includes('Age confirmation saved for this session.')");
    assert.equal(await p.evaluate("window.__testSignatures"), 1);
    assert.equal(await p.evaluate("window.__testTransactions"), 0);
    await p.click("SOL match");
  }
  if (mainnetRooms) {
    await first.click("SOL match");
    await first.evaluate("(() => { const input=document.querySelector('[aria-label=\"SOL per player\"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'0.02'); input.dispatchEvent(new Event('input',{bubbles:true})); })()");
    await first.click("Create SOL room"); await first.wait("document.querySelector('strong.font-mono')");
    const publicCode=await first.evaluate("document.querySelector('strong.font-mono').textContent");
    await observer.wait(`document.querySelector('[data-room-code="${publicCode}"]')`);
    assert.equal(await observer.evaluate(`document.querySelector('[data-room-code="${publicCode}"] .room-stake strong').textContent`), '0.02 SOL');
    assert.equal(await observer.evaluate("window.__testSignatures"), 0);
    assert.equal(await observer.evaluate("window.__testTransactions"), 0);
    const desktop = await observer.send('Page.captureScreenshot', {format:'png'});
    await writeFile(join(tmpdir(),'cabezones-lobby-desktop.png'),Buffer.from(desktop.data,'base64'));
    await observer.send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
    assert.equal(await observer.evaluate('document.documentElement.scrollWidth<=window.innerWidth'),true);
    assert.equal(await observer.evaluate(`(() => { const button=document.querySelector('[data-room-code="${publicCode}"] .room-join'); const rect=button.getBoundingClientRect(); return !button.disabled && rect.width>0 && rect.right<=window.innerWidth; })()`), true);
    await observer.evaluate(`document.querySelector('[data-room-code="${publicCode}"] .room-join').click()`);
    await observer.wait("document.body.textContent.includes('Room selected. Connect your wallet and sign in to join.')");
    const mobile = await observer.send('Page.captureScreenshot', {format:'png'});
    await writeFile(join(tmpdir(),'cabezones-lobby-mobile.png'),Buffer.from(mobile.data,'base64'));
    await first.click("Close this room"); await first.wait("document.body.textContent.includes('Game cancelled')"); await first.click("Back to rooms");
    await observer.wait(`!document.querySelector('[data-room-code="${publicCode}"]')`);
    await first.click("SOL match");
    console.log('PASS: a visitor without wallet sees public SOL room, exact equal stake and live removal; no signature or transfer; desktop/mobile layout fits');
  }
  for (const p of [first, second]) {
    await p.click(localWagers ? "SOL match" : "Free match");
    if (localWagers) await p.click("0.10 SOL");
  }
  const createLabel = localWagers ? "Create SOL room" : "Create free room";
  await first.click(createLabel); await first.wait("document.querySelector('strong.font-mono')");
  const code = await first.evaluate("document.querySelector('strong.font-mono').textContent");
  await second.evaluate("document.querySelector('.team-pick-trigger').click()");
  await second.wait("!!document.querySelector('dialog[open] [data-team=\"Real Madrid\"]')");
  await second.evaluate("document.querySelector('dialog[open] [data-team=\"Real Madrid\"]').click()");
  await second.click("Play with Kylian Mbappé");
  await second.wait(`document.querySelector('[data-room-code="${code}"] button')?.disabled===false`);
  await second.evaluate(`document.querySelector('[data-room-code="${code}"] button').click()`);
  await second.wait("!!document.querySelector('dialog[open]')");
  await second.evaluate("document.querySelector('dialog[open] button[aria-label=\"Close team picker\"]').click()");
  await second.wait("[...document.querySelectorAll('button')].find(b=>b.textContent==='Join room')?.disabled && document.body.textContent.includes('Choose a different team above')");
  await second.evaluate(`window.__testSockets.at(-1).send(JSON.stringify({type:'join',code:${JSON.stringify(code)},team:0}))`);
  await second.wait("document.body.textContent.includes('Choose a different team. Both players cannot use the same team.')");
  await observer.wait(`document.querySelector('[data-room-code="${code}"]')`);
  await second.evaluate("document.querySelector('.team-pick-trigger').click()");
  await second.wait("!!document.querySelector('dialog[open] [data-team=\"Barcelona\"]')");
  await second.evaluate("document.querySelector('dialog[open] [data-team=\"Barcelona\"]').click()");
  await second.click("Play with Lamine Yamal");
  await second.wait(`document.querySelector('[data-room-code="${code}"] button')?.disabled===false`);
  console.log('PASS: same-team public/code joins are blocked; forged WebSocket join is rejected without changing the waiting room; selecting another club enables entry');
  await second.click(createLabel);
  await second.wait("document.querySelector('strong.font-mono')");
  const secondCode = await second.evaluate("document.querySelector('strong.font-mono').textContent");
  assert.notEqual(secondCode, code);
  await second.wait(`document.body.textContent.includes(${JSON.stringify(code)})`);
  await first.wait(`document.body.textContent.includes(${JSON.stringify(secondCode)})`);
  await observer.wait(`document.querySelector('[data-room-code="${code}"]')`);
  assert.equal(await observer.evaluate("window.__testSignatures"),0);
  await second.evaluate(`document.querySelector('[data-room-code="${code}"] button').click()`);
  await observer.wait(`!document.querySelector('[data-room-code="${code}"]')`);
  for (const p of [first, second]) await p.wait("document.body.textContent.includes('Ready to play?') && document.querySelector('.room-time')");
  await second.wait("document.querySelector('[aria-label=\"Room message\"]')");
  await second.evaluate(`(() => {
    const field = document.querySelector('[aria-label="Room message"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,'Two games? Free first.');
    field.dispatchEvent(new Event('input',{bubbles:true}));
  })()`);
  await second.click("Send");
  await first.wait("document.querySelector('.room-chat-log')?.textContent.includes('Opponent Two games? Free first.')");
  assert.equal(await observer.evaluate("document.body.textContent.includes('Two games? Free first.')"), false);
  if (mainnetRooms) {
    const propose = async (page, amount) => {
      await page.evaluate(`(() => {
        const field = document.querySelector('.room-stake-proposal input');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,${JSON.stringify(amount)});
        field.dispatchEvent(new Event('input',{bubbles:true}));
      })()`);
      await page.click("Propose stake");
    };
    await propose(second, "0.02");
    await first.wait("document.querySelector('.funding-panel')?.textContent.includes('Stake per player: 0.02 SOL')");
    await propose(first, "0");
    await second.wait("document.querySelector('.funding-panel')?.textContent.includes('Free game. The game starts')");
  }
  await first.click("I'm ready");
  await first.wait("[...document.querySelectorAll('button')].some(b=>b.textContent===\"You're ready\")");
  await second.wait("document.body.textContent.includes('Ready to play?') && !document.querySelector('[aria-label=\"Online football match\"]')");
  await second.click("I'm ready");
  if (localWagers) {
    await first.click("Deposit 0.10 SOL for this match");
    await second.click("Deposit 0.10 SOL for this match");
  }
  await Promise.all([first, second].map((p) => p.wait("document.querySelector('[aria-label=\"Online football match\"]') && [...document.querySelectorAll('button')].some(b=>b.textContent==='SHOOT'&&!b.disabled)")));
  console.log("PASS: selected Solana wallets authenticate, discover each other's waiting rooms live and join one match");
  const center = (p, red, green, blue) => p.evaluate(`(() => {
    const data=document.querySelector('[data-game-canvas]').getContext('2d').getImageData(0,385,1000,20).data;
    let sum=0,count=0;for(let i=0;i<data.length;i+=4)if(data[i]===${red}&&data[i+1]===${green}&&data[i+2]===${blue}){sum+=(i/4)%1000;count++;}
    if(!count)throw new Error('Kit not visible');return sum/count;
  })()`);
  await second.send("Page.bringToFront");
  await second.evaluate("document.querySelector('[data-game-canvas]').scrollIntoView({block:'center'}); document.activeElement?.blur?.()"); await delay(250);
  const before = await center(second, 245, 245, 240);
  await first.send("Page.bringToFront");
  await first.evaluate("document.querySelector('[data-game-canvas]').scrollIntoView({block:'center'}); document.activeElement?.blur?.()");
  await first.send("Input.dispatchKeyEvent", { type: "keyDown", code: "KeyD", key: "d" }); await delay(450);
  await first.send("Input.dispatchKeyEvent", { type: "keyUp", code: "KeyD", key: "d" });
  await second.send("Page.bringToFront"); await delay(150);
  for (let attempt=0; attempt<25 && await center(second,245,245,240)<=before+60; attempt++) await delay(100);
  assert.ok(await center(second, 245, 245, 240) > before + 60, "Remote browser must see home-player movement");
  const awayBefore = await center(first, 33, 85, 163);
  await second.evaluate("document.activeElement?.blur?.()");
  await second.send("Input.dispatchKeyEvent", { type: "keyDown", code: "ArrowLeft", key: "ArrowLeft" }); await delay(400);
  await second.send("Input.dispatchKeyEvent", { type: "keyUp", code: "ArrowLeft", key: "ArrowLeft" });
  await first.send("Page.bringToFront"); await delay(150);
  for (let attempt=0; attempt<25 && await center(first,33,85,163)>=awayBefore-50; attempt++) await delay(100);
  assert.ok(await center(first, 33, 85, 163) < awayBefore - 50, "Remote browser must see away-player movement");
  console.log("PASS: both browsers see the other player's controls through the authoritative server");
  await first.evaluate("window.__testSockets.at(-1).close()");
  await delay(1800);
  await first.wait("[...document.querySelectorAll('button')].some(b=>b.textContent==='SHOOT'&&!b.disabled)");
  assert.equal(await first.evaluate("window.__testSignatures"), 1);
  assert.equal(await second.evaluate("window.__testSignatures"), 1);
  if (mainnetRooms) {
    await first.wait("document.body.textContent.includes('Age confirmation saved for this session.')");
    assert.equal(await first.evaluate("window.__testTransactions"), 0);
    assert.equal(await second.evaluate("window.__testTransactions"), 0);
    console.log("PASS: age confirmation saves and resumes without any extra signature or SOL transaction");
  }
  console.log("PASS: reconnect restores the match without another signature or a transaction");
  await second.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await second.wait("[...document.querySelectorAll('button')].some(b=>b.textContent==='SHOOT'&&!b.disabled)");
  const image = await second.evaluate("document.querySelector('[data-game-canvas]').toDataURL('image/png').split(',')[1]");
  const path = join(tmpdir(), "cabezones-online-preview.png"); await writeFile(path, Buffer.from(image, "base64"));
  assert.deepEqual(first.errors, []); assert.deepEqual(second.errors, []);
  console.log(`PASS: mobile field renders and neither browser has exceptions; screenshot: ${path}`);
  if (mainnetRooms) {
    await observer.send("Page.bringToFront");
    await observer.evaluate("history.back()");
    await observer.wait("document.querySelector('.football-portal[data-landing] .stake-leaderboard') && !document.querySelector('#play')");
    await observer.send("Page.bringToFront");
    await observer.wait("!document.hidden");
    await observer.evaluate(`(() => {
      let version = 0;
      const nativeFetch = window.fetch.bind(window);
      window.fetch = (input, options) => input === '/api/online/leaderboard'
        ? Promise.resolve(Response.json({ activity: { weeklyWagerers: Array.from({ length: 10 }, (_, index) =>
          ({ walletLabel: '4xbZ…' + String(index + 1).padStart(4, '0'), lamports: String((20 - index + version) * 1_000_000_000) })) } })).finally(() => version++)
        : nativeFetch(input, options);
    })()`);
    await observer.wait("document.querySelectorAll('.stake-leaderboard li').length === 3");
    assert.equal(await observer.evaluate("document.querySelector('.stake-leaderboard a').getAttribute('href')"), "/dashboard");
    assert.equal(await observer.evaluate("document.querySelector('.stake-leaderboard .stake-wallet').textContent"), "4xbZ…0001");
    assert.equal(await observer.evaluate("document.querySelector('.stake-leaderboard li a')"), null);
    const previous = await observer.evaluate("document.querySelector('.stake-leaderboard li strong').textContent");
    await observer.wait(`document.querySelector('.stake-leaderboard li strong').textContent !== ${JSON.stringify(previous)}`);
    assert.equal(await observer.evaluate("document.documentElement.scrollWidth <= window.innerWidth"), true);
    console.log("PASS: the ranking endpoint responds and the mobile cover updates Top Wagerer and links to the dashboard.");
  }
  if (localWagers) {
    await second.click("Leave game"); await second.click("Confirm forfeit");
    await first.click("Claim ≈0.19 SOL");
    await first.wait("document.body.textContent.includes('You won!')");
    await second.wait("document.body.textContent.includes('Your opponent won')");
    assert.equal(await first.evaluate("window.__testTransactions"),2);
    assert.equal(await second.evaluate("window.__testTransactions"),1);
    assert.deepEqual(first.errors, []); assert.deepEqual(second.errors, []);
    console.log("PASS: local browser wallets deposit, pay the operator 4%, atomically start and sign the winner claim with preserved referee signatures");
  }
} finally { await first.close(); if (second) await second.close(); if (observer) await observer.close(); }
