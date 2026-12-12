// Runs the deployed binary on a LOCAL validator. No real wallets or SOL.
import {test,before} from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {readFile} from "node:fs/promises";
import {createMatchChain} from "../../web/server/chain.ts";
import {MatchEngine} from "../../web/server/engine.ts";
import {MatchJournal} from "../../web/server/journal.ts";
import {verifyTransactionOffer} from "../../web/lib/solana/transactions.ts";
import {PLATFORM_TREASURY,wagerAmounts} from "../../web/lib/solana/fees.ts";
const require = createRequire(new URL("../../web/package.json",import.meta.url));
const {Connection,Keypair,PublicKey} = require("@solana/web3.js");
const rpc = process.env.ANCHOR_PROVIDER_URL || "http://127.0.0.1:8899";
assert.ok(["localhost","127.0.0.1"].includes(new URL(rpc).hostname));
const connection = new Connection(rpc,{commitment:"finalized",httpHeaders:{Connection:"close"}});
const programId = JSON.parse(await readFile(new URL("../target/idl/cabezones_escrow.json",import.meta.url),"utf8")).address;
before(async()=>{
  // Mainnet's fee wallet already exists above its rent reserve. Reproduce that
  // state locally so a small first commission need not create a new account.
  const treasury=new PublicKey(PLATFORM_TREASURY);
  if (!await connection.getAccountInfo(treasury)) {
    const signature=await connection.requestAirdrop(treasury,await connection.getMinimumBalanceForRentExemption(0));
    const status=await connection.confirmTransaction({...await connection.getLatestBlockhash(),signature},"finalized");
    assert.equal(status.value.err,null);
  }
});
async function funded() {
  const wallet = Keypair.generate();
  const signature = await connection.requestAirdrop(wallet.publicKey,2_000_000_000);
  for(let i=0;i<120;i++) {
    const result = (await connection.getSignatureStatuses([signature])).value[0];
    if(result?.confirmationStatus==="finalized") return wallet;
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  throw new Error("Local airdrop did not finalize");
}
for(const {winner,automatic} of [{winner:0,automatic:false},{winner:1,automatic:false},{winner:1,automatic:true}]) test(`player ${winner+1} receives the exact net prize ${automatic ? "automatically without a player signature" : "with a signed claim and winner-paid fees"}`,async()=>{
  const players = [await funded(),await funded()];
  const referee = Keypair.generate(); // Zero balance, signs but never pays.
  const sponsor = automatic ? await funded() : null;
  const chain = await createMatchChain({SOLANA_CLUSTER:"localnet",SOLANA_RPC_URL:rpc,SOLANA_ESCROW_PROGRAM_ID:programId,REFEREE_KEYPAIR:JSON.stringify([...referee.secretKey]),
    ...(sponsor ? {LOCAL_SETTLEMENT_PAYER_KEYPAIR:JSON.stringify([...sponsor.secretKey])} : {})});
  let now = Date.now();
  const journal = new MatchJournal(":memory:");
  const engine = new MatchEngine(chain,journal,()=>now);
  try {
    players.forEach(wallet=>engine.attach(wallet.publicKey.toBase58(),{origin:"http://127.0.0.1:3107",send(){}}));
    const room = await engine.create(players[0].publicKey.toBase58(),"10000000",0);
    await engine.join(players[1].publicKey.toBase58(),room.code,1);
    const {ticket} = room;
    const treasury = new PublicKey(PLATFORM_TREASURY);
    const commissionBefore = await connection.getBalance(treasury);
    async function execute(offer,payer,result) {
      const tx = await verifyTransactionOffer(offer,ticket,payer.publicKey.toBase58(),result);
      tx.sign([payer]);
      const signature = await connection.sendRawTransaction(tx.serialize(),{skipPreflight:false});
      const status = await connection.confirmTransaction({signature,blockhash:offer.blockhash,lastValidBlockHeight:offer.lastValidBlockHeight},"finalized");
      assert.equal(status.value.err,null); return signature;
    }
    await execute(await engine.prepareWalletOperation(ticket.host,"deposit","host"),players[0]);
    await execute(await engine.prepareWalletOperation(ticket.guest,"deposit","guest"),players[1]);
    await engine.checkFunding(ticket.host);
    assert.equal(room.phase,"countdown");
    now += 3100; engine.tick();
    assert.equal(room.phase,"playing");
    const payer=players[winner], loser=players[1-winner];
    const balances=await Promise.all(players.map(wallet=>connection.getBalance(wallet.publicKey)));
    const sponsorBalance = sponsor ? await connection.getBalance(sponsor.publicKey) : 0;
    room.game.score[winner]=1; room.game.seconds=0.001;
    now += 20; engine.tick();
    for(let i=0;engine.busy.has(room.code)&&i<100;i++) await new Promise(resolve=>setTimeout(resolve,20));
    assert.equal(room.winner,winner);assert.equal(room.reason,"score");
    const amounts=wagerAmounts(ticket.stake);
    if (sponsor) {
      await engine.settle(room);
      assert.equal(room.phase,"finished");
      assert.ok(room.settlementSignature);
      const receipt = await connection.getTransaction(room.settlementSignature, {commitment:"finalized",maxSupportedTransactionVersion:0});
      assert.ok(receipt?.meta && !receipt.meta.err);
      assert.deepEqual(receipt.transaction.message.staticAccountKeys.slice(0,receipt.transaction.message.header.numRequiredSignatures).map(key=>key.toBase58()),
        [sponsor.publicKey.toBase58(),referee.publicKey.toBase58()]);
      assert.equal(await connection.getBalance(payer.publicKey),balances[winner]+Number(amounts.prize));
      assert.equal(await connection.getBalance(loser.publicKey),balances[1-winner]);
      assert.equal(await connection.getBalance(sponsor.publicKey),sponsorBalance-receipt.meta.fee);
      assert.equal(await connection.getBalance(treasury),commissionBefore+Number(amounts.totalCommission));
      assert.equal(await chain.settle(ticket,winner,room.resultHash),null);
      return;
    }
    assert.equal(room.phase,"settling");
    await assert.rejects(()=>engine.prepareWalletOperation(loser.publicKey.toBase58(),"settlement","loser"));
    const claim=await engine.prepareWalletOperation(payer.publicKey.toBase58(),"settlement","winner");
    const signature=await execute(claim,payer,{outcome:winner,hash:room.resultHash});
    assert.equal(await connection.getBalance(payer.publicKey),balances[winner]+Number(amounts.prize)-claim.networkFeeLamports);
    assert.equal(await connection.getBalance(loser.publicKey),balances[1-winner]);
    assert.equal(await connection.getBalance(treasury),commissionBefore+Number(amounts.totalCommission));
    assert.equal(await connection.getBalance(referee.publicKey),0);
    await engine.recordSettlement(payer.publicKey.toBase58(),ticket.matchId,signature);
    assert.equal(room.phase,"finished");assert.equal(room.settlementSignature,signature);
    await assert.rejects(()=>engine.prepareWalletOperation(payer.publicKey.toBase58(),"settlement","duplicate"));
    assert.equal(await chain.confirmSettlement(ticket,payer.publicKey.toBase58(),winner,room.resultHash,signature),true);
    await assert.rejects(()=>chain.confirmSettlement(ticket,payer.publicKey.toBase58(),1-winner,room.resultHash,signature));
  } finally {journal.close();}
});
