// Read-only quotation and unsigned simulation. Never signs or broadcasts.
import assert from "node:assert/strict";
import {readFile,writeFile} from "node:fs/promises";
import {randomBytes} from "node:crypto";
import {PublicKey,TransactionMessage} from "@solana/web3.js";
import {rpcConnection} from "../lib/solana/rpc.ts";
import {operationInstructions} from "../lib/solana/transactions.ts";
import {ESCROW_ACCOUNT_SIZE,prepareTransaction} from "../lib/solana/escrow.ts";
import {wagerAmounts,PLATFORM_TREASURY,MAX_NETWORK_FEE_LAMPORTS} from "../lib/solana/fees.ts";
import {formatSol} from "../lib/solana/amounts.ts";
import {deploymentPrice} from "../lib/solana/transport.mjs";
const config=JSON.parse(await readFile(new URL("../../solana/service-activation.json",import.meta.url),"utf8"));
const host="2p5hSHE2dsU1mURatBWWWjUUAADTFA946qJ1kBXFpHAz",guest="52Ke8gokk8pyBn2irSzTdC7tAtepD8onfw9QLg2KiWyH",stake="100000";
assert.notEqual(host,guest);assert.equal(guest,PLATFORM_TREASURY);
const connection=await rpcConnection("mainnet-beta");
assert.equal(await connection.getGenesisHash(),"5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d");
const now=Math.floor(Date.now()/1000);
const ticket={code:"USER_TEST",host,guest,referee:config.referee,programId:config.programId,cluster:"mainnet-beta",stake,matchId:randomBytes(32).toString("hex"),depositDeadline:now+240,settleDeadline:now+1700};
const [accounts,escrowReserve,walletReserve,price,lifetime]=await Promise.all([
  connection.getMultipleAccountsInfo([new PublicKey(host),new PublicKey(guest)],"finalized"),
  connection.getMinimumBalanceForRentExemption(ESCROW_ACCOUNT_SIZE),connection.getMinimumBalanceForRentExemption(0),deploymentPrice(),connection.getLatestBlockhash("finalized")]);
for(const account of accounts)assert.ok(account&&!account.executable&&account.owner.toBase58()==="11111111111111111111111111111111");
const fees={};
for(const [name,action,payer] of [["hostDeposit","create",host],["guestDepositAndStart","fund-start",guest],["winnerClaim","settle",host]]) {
  const instructions=operationInstructions({action,payer,outcome:0,resultHash:"01".repeat(32)},ticket);
  const message=new TransactionMessage({payerKey:new PublicKey(payer),recentBlockhash:lifetime.blockhash,instructions}).compileToV0Message();
  const fee=(await connection.getFeeForMessage(message,"confirmed")).value;
  assert.ok(Number.isSafeInteger(fee)&&fee>=0&&fee<=MAX_NETWORK_FEE_LAMPORTS);fees[name]=fee;
}
const {escrowInstruction}=await import("../lib/solana/escrow.ts");
const closeMessage=new TransactionMessage({payerKey:new PublicKey(host),recentBlockhash:lifetime.blockhash,instructions:[escrowInstruction("close",ticket,host)]}).compileToV0Message();
fees.recoverReserve=(await connection.getFeeForMessage(closeMessage,"confirmed")).value;
assert.ok(Number.isSafeInteger(fees.recoverReserve)&&fees.recoverReserve>=0&&fees.recoverReserve<=MAX_NETWORK_FEE_LAMPORTS);
const amounts=wagerAmounts(stake),totalNetwork=Object.values(fees).reduce((a,b)=>a+b,0);
const requiredHost=walletReserve+escrowReserve+Number(stake)+fees.hostDeposit+fees.winnerClaim+fees.recoverReserve;
const requiredGuest=walletReserve+Number(stake)+fees.guestDepositAndStart;
let simulation="not_run_insufficient_balance";
if(accounts[0].lamports>=requiredHost) {await prepareTransaction(connection,operationInstructions({action:"create",payer:host},ticket),host);simulation="passed_without_signing_or_broadcasting";}
let fullFlowSimulation="not_run_insufficient_balance";
if(accounts[0].lamports>=requiredHost&&accounts[1].lamports>=requiredGuest) {
  await prepareTransaction(connection,[...operationInstructions({action:"create",payer:host},ticket),
    ...operationInstructions({action:"fund-start",payer:guest},ticket),
    ...operationInstructions({action:"settle",payer:host,outcome:0,resultHash:"01".repeat(32)},ticket),
    escrowInstruction("close",ticket,host)],host);
  fullFlowSimulation="create_fund_start_settle_close_passed_unsigned_no_broadcast";
}
const plan={status:"awaiting_wallet_signatures",quotedAt:new Date().toISOString(),network:"mainnet-beta",host,guest,programId:config.programId,treasury:PLATFORM_TREASURY,guestIsTreasury:true,
  stakeLamports:Number(stake),stakeSOL:formatSol(stake),prizeSOL:formatSol(amounts.prize),totalCommissionSOL:formatSol(amounts.totalCommission),
  estimatedNetworkFeesLamports:fees,estimatedNetworkTotalSOL:formatSol(BigInt(totalNetwork)),solUsd:price,estimatedNetworkTotalUSD:totalNetwork/1e9*price,
  recoverableEscrowReserveSOL:formatSol(BigInt(escrowReserve)),balancesLamports:{host:accounts[0].lamports,guest:accounts[1].lamports},
  hostBalanceSufficient:accounts[0].lamports>=requiredHost,guestBalanceSufficient:accounts[1].lamports>=requiredGuest,initialDepositSimulation:simulation,fullFlowSimulation,
  startUrl:"https://criptolaunch.vercel.app/?stake=0.0001",walletSignaturesRequired:true,mainnetTransactionsSubmitted:0,
  note:"The second player is also the fee recipient, so its exact transaction balance change combines both roles. All signature approvals remain in the owner's wallets. A URL only prefills the amount."};
await writeFile(new URL("../../solana/mainnet-smoke-plan.json",import.meta.url),JSON.stringify(plan,null,2)+"\n");console.log(JSON.stringify(plan,null,2));
