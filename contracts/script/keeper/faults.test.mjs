// Runs the real keeper against a fake RPC that misbehaves. No network, no Foundry: npm test

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { AbiCoder, Interface, Transaction, ZeroHash, getAddress, toQuantity } from "ethers";

const KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d"; // anvil #1, public test key
const VAULT = getAddress("0x" + "aa".repeat(20));
const NFTVAULT = getAddress("0x" + "cc".repeat(20));
const GOOD = "0x" + "11".repeat(20);
const BAD = "0x" + "22".repeat(20);
const DUST = "0x" + "33".repeat(20);
const ETH = 10n ** 18n;
const abi = new Interface([
  "function poke()",
  "function price() view returns (uint256,bool)",
  "function liquidationPrice() view returns (uint256,bool)",
  "function lastObservation() view returns (uint256)",
  "function MIN_INTERVAL() view returns (uint256)",
  "function isLiquidatable(address) view returns (bool)",
  "function collateralOf(address) view returns (uint256)",
  "function liquidator() view returns (address)",
  "function pool() view returns (address)",
  "function oracle() view returns (address)",
  "function debtOf(address) view returns (uint256)",
  "function liquidate(address,uint256)",
  "function liquidatePartial(address,uint256)",
  "function partialCloseBps() view returns (uint16)",
  "function quoteSell(uint256) view returns (uint256)",
  "function kind() view returns (uint8)",
  "function positionCount(address) view returns (uint256)",
  "function referenceBps() view returns (uint256)",
  "function totalNfts() view returns (uint256)",
  "function startAuction(address)",
  "function auctionOf(address) view returns (address,uint64,uint256,uint256)",
  "function AUCTION_DURATION() view returns (uint256)",
  "event Borrowed(address indexed borrower, uint256 amount)",
]);
const rpcError = (message) => Object.assign(new Error(message), { code: -32005 });

/** `minesAt(sent)` decides whether the newest transaction is mined; `receiptFailures` breaks receipt reads. */
async function fakeRpc({ receiptFailures = 0, minesAt = () => true, oracleReady = true, status = 200, gasPrice = 1000, maxLogBlocks = Infinity, maxSent = Infinity, saleWorks = true, oracleOf, countLag = 0, fullSaleBlocked = false, partialCloseBps = 0, nftKind = 0, nftOracleOf, auctionStart = 0, auctionDuration = 1000, positionCount = 2, referenceBps = 10_000, nftBorrowed = [] } = {}) {
  const sent = [];
  const calls = [];
  const mined = new Map();
  let requests = 0;
  const ranges = [];
  const call = (data, to) => {
    const f = abi.parseTransaction({ data });
    calls.push({ name: f.name, args: f.args, to });
    const out = (...v) => abi.encodeFunctionResult(f.name, v);
    switch (f.name) {
      case "price": return out(2n * ETH, true);
      case "liquidationPrice": return out(2n * ETH, oracleReady);
      case "lastObservation": return out(1000);
      case "MIN_INTERVAL": return out(60);
      case "debtOf": return out(f.args[0].toLowerCase() === DUST ? 1n : ETH);
      case "isLiquidatable":
        if (f.args[0].toLowerCase() === BAD) throw rpcError("rate limited");
        return out(oracleReady);
      case "collateralOf": return out(ETH);
      case "liquidator": case "pool": return out(VAULT);
      case "oracle": return out(to?.toLowerCase() === NFTVAULT.toLowerCase() ? (nftOracleOf ?? VAULT) : (oracleOf ?? to));
      case "kind": return out(nftKind);
      case "positionCount": return out(positionCount);
      case "referenceBps": return out(referenceBps);
      case "totalNfts": return out(positionCount);
      case "AUCTION_DURATION": return out(auctionDuration);
      // The fake chain clock is 2000 (see eth_getBlockByNumber), so auctionStart picks active vs expired.
      case "auctionOf": return out(VAULT, auctionStart, ETH, ETH / 2n);
      case "quoteSell":
        if (!saleWorks) throw rpcError("no market");
        return out(ETH);
      case "liquidate":
        if (fullSaleBlocked) throw rpcError("slippage");
        return "0x";
      case "partialCloseBps": return out(partialCloseBps);
      default: return "0x";
    }
  };
  const handle = (method, params) => {
    switch (method) {
      case "eth_chainId": return toQuantity(57073);
      case "eth_blockNumber": return toQuantity(5000);
      case "eth_getBlockByNumber":
        return { number: toQuantity(5000), hash: ZeroHash, parentHash: ZeroHash, timestamp: toQuantity(2000), nonce: "0x0000000000000000", difficulty: "0x0", gasLimit: toQuantity(3e7), gasUsed: "0x0", miner: VAULT, extraData: "0x", baseFeePerGas: toQuantity(1000), transactions: [] };
      case "eth_getBalance": return toQuantity(ETH);
      case "eth_gasPrice": case "eth_maxPriorityFeePerGas": return toQuantity(gasPrice);
      case "eth_estimateGas": return toQuantity(100_000);
      case "eth_getLogs": {
        const [from, to] = [Number(params[0].fromBlock), Number(params[0].toBlock)];
        if (to - from + 1 > maxLogBlocks) throw rpcError("query exceeds max results 20000");
        ranges.push([from, to]);
        if (params[0].address?.toLowerCase() !== NFTVAULT.toLowerCase() || to !== 5000) return [];
        return nftBorrowed.map((borrower, i) => ({
          address: NFTVAULT,
          topics: [abi.getEvent("Borrowed").topicHash, AbiCoder.defaultAbiCoder().encode(["address"], [borrower])],
          data: AbiCoder.defaultAbiCoder().encode(["uint256"], [ETH]),
          blockNumber: toQuantity(5000), blockHash: ZeroHash, transactionHash: ZeroHash,
          transactionIndex: "0x0", logIndex: toQuantity(i), removed: false,
        }));
      }
      case "eth_getTransactionCount": {
        const count = new Set([...mined.values()].map((t) => t.nonce)).size;
        return toQuantity(Math.max(0, count - countLag));
      }
      case "eth_call": return call(params[0].data ?? params[0].input, params[0].to);
      case "eth_sendRawTransaction": {
        if (sent.length >= maxSent) throw rpcError("insufficient funds");
        const tx = Transaction.from(params[0]);
        if ([...mined.values()].some((t) => t.nonce === tx.nonce)) throw rpcError("nonce too low");
        sent.push({ name: abi.parseTransaction(tx).name, args: abi.parseTransaction(tx).args, to: tx.to, nonce: tx.nonce, maxFee: tx.maxFeePerGas, tip: tx.maxPriorityFeePerGas, hash: tx.hash });
        if (minesAt(sent)) mined.set(tx.hash, tx);
        return tx.hash;
      }
      case "eth_getTransactionReceipt": {
        if (receiptFailures-- > 0) throw rpcError("rate limited");
        if (!mined.has(params[0])) return null;
        return { transactionHash: params[0], transactionIndex: "0x0", blockHash: ZeroHash, blockNumber: toQuantity(5000), from: VAULT, to: VAULT, cumulativeGasUsed: "0x1", gasUsed: "0x1", effectiveGasPrice: "0x1", contractAddress: null, logs: [], logsBloom: "0x" + "0".repeat(512), status: "0x1", type: "0x2" };
      }
      default: throw rpcError(`unexpected ${method}`);
    }
  };
  const answer = ({ id, method, params }) => {
    try {
      return { jsonrpc: "2.0", id, result: handle(method, params) };
    } catch (err) {
      return { jsonrpc: "2.0", id, error: { code: err.code ?? -32000, message: err.message } };
    }
  };
  const server = http.createServer(async (req, res) => {
    requests++;
    let body = "";
    for await (const part of req) body += part;
    if (status !== 200) return res.writeHead(status).end("down");
    const json = JSON.parse(body);
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(Array.isArray(json) ? json.map(answer) : answer(json)));
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const url = `http://127.0.0.1:${server.address().port}/secret-api-key`;
  return { url, sent, calls, ranges, requests: () => requests, close: () => server.close() };
}

function runOnce(urls, { borrowers = [], state, settings } = {}) {
  const stateFile = join(mkdtempSync(join(tmpdir(), "keeper-test-")), "state.json");
  writeFileSync(stateFile, state ?? JSON.stringify({ markets: { [VAULT]: { startBlock: 4000, scannedTo: 4999, borrowers } } }));
  const child = spawn(process.execPath, [fileURLToPath(new URL("keeper.mjs", import.meta.url)), "--once"], {
    env: { INK_RPC_URL: urls.join(","), KEEPER_PRIVATE_KEY: KEY, ORACLE_ADDRESS: VAULT, VAULT_ADDRESS: VAULT, START_BLOCK: "4000", STATE_FILE: stateFile, TX_WAIT_MS: "2500", ...settings },
  });
  let out = "";
  for (const s of [child.stdout, child.stderr]) s.on("data", (d) => (out += d));
  return new Promise((ok) =>
    child.on("close", (code) => {
      assert.ok(!out.includes(KEY.slice(2)), "the key never appears in the logs");
      assert.ok(!out.includes("secret-api-key"), "the RPC URL never appears in the logs");
      ok({ code, out, stateFile });
    }),
  );
}

test("failed receipt reads do not stop the keeper", async (t) => {
  const rpc = await fakeRpc({ receiptFailures: 1 });
  t.after(rpc.close);
  const { code, out } = await runOnce([rpc.url]);
  assert.match(out, /poke mined/);
  assert.equal(code, 0, out);
});

test("a stuck transaction is replaced at the same nonce with a higher fee", async (t) => {
  const rpc = await fakeRpc({ minesAt: (sent) => sent.length >= 2 });
  t.after(rpc.close);
  const { code, out } = await runOnce([rpc.url]);
  assert.equal(code, 0, out);
  assert.equal(rpc.sent.length, 2);
  assert.equal(rpc.sent[0].nonce, rpc.sent[1].nonce);
  assert.ok(rpc.sent[1].maxFee * 100n >= rpc.sent[0].maxFee * 110n);
  assert.ok(rpc.sent[1].tip * 100n >= rpc.sent[0].tip * 110n);
});

test("an absurd fee from the RPC is capped", async (t) => {
  const rpc = await fakeRpc({ gasPrice: 5_000_000_000_000n });
  t.after(rpc.close);
  const { code, out } = await runOnce([rpc.url]);
  assert.equal(code, 0, out);
  assert.match(out, /WARNING: the fee is limited/);
  assert.equal(rpc.sent[0].maxFee, 1_000_000_000n);
  assert.ok(rpc.sent[0].tip <= rpc.sent[0].maxFee);
});

test("one failing borrower check does not block other liquidations, and dust is skipped", async (t) => {
  const rpc = await fakeRpc();
  t.after(rpc.close);
  const { out } = await runOnce([rpc.url], { borrowers: [BAD, DUST, GOOD] });
  assert.match(out, /liquidation check failed for 1 of 2/);
  const liquidated = rpc.sent.filter((s) => s.name === "liquidate").map((s) => s.args[0].toLowerCase());
  assert.deepEqual(liquidated, [GOOD]);
});

test("an oracle without history is reported and nothing is liquidated", async (t) => {
  const rpc = await fakeRpc({ oracleReady: false });
  t.after(rpc.close);
  const { out } = await runOnce([rpc.url], { borrowers: [GOOD] });
  assert.match(out, /ERROR .*unbroken history/);
  assert.ok(rpc.sent.every((s) => s.name === "poke"));
});

test("falls back to the second RPC when the first one is down", async (t) => {
  const down = await fakeRpc({ status: 500 });
  const rpc = await fakeRpc();
  t.after(down.close);
  t.after(rpc.close);
  const { code, out } = await runOnce([down.url, rpc.url]);
  assert.equal(code, 0, out);
  assert.ok(down.requests() > 0);
});

test("a damaged state file starts a full scan", async (t) => {
  const rpc = await fakeRpc();
  t.after(rpc.close);
  const { code, out } = await runOnce([rpc.url], {
    state: JSON.stringify({ markets: { [VAULT]: { startBlock: 4000, scannedTo: 4999, borrowers: [GOOD, "nope"] } } }),
  });
  assert.match(out, /scanning again/);
  assert.match(out, /borrowers=0/);
  assert.equal(code, 0, out);
});

test("serves several markets from one wallet, each with its own borrowers", async (t) => {
  const rpc = await fakeRpc();
  t.after(rpc.close);
  const second = getAddress("0x" + "bb".repeat(20));
  const { code, out } = await runOnce([rpc.url], {
    settings: { ORACLE_ADDRESS: `${VAULT},${second}`, VAULT_ADDRESS: `${VAULT}, ${second}`, START_BLOCK: "4000,4500" },
    state: JSON.stringify({
      markets: {
        [VAULT]: { startBlock: 4000, scannedTo: 4999, borrowers: [GOOD] },
        [second]: { startBlock: 4500, scannedTo: 4999, borrowers: ["0x" + "44".repeat(20)] },
      },
    }),
  });
  assert.equal(code, 0, out);
  assert.deepEqual(rpc.sent.map((s) => s.name), ["poke", "poke", "liquidate", "liquidate"]);
  assert.deepEqual(rpc.sent.map((s) => s.nonce), [0, 1, 2, 3]);
  assert.deepEqual(rpc.sent.slice(2).map((s) => s.args[0].toLowerCase()), [GOOD, "0x" + "44".repeat(20)]);
});

test("a node that is one transaction behind does not stop the second market", async (t) => {
  const rpc = await fakeRpc({ countLag: 1 });
  t.after(rpc.close);
  const second = getAddress("0x" + "bb".repeat(20));
  const { code, out } = await runOnce([rpc.url], { settings: { ORACLE_ADDRESS: `${VAULT},${second}`, VAULT_ADDRESS: `${VAULT},${second}`, START_BLOCK: "4000,4500" } });
  assert.equal(code, 0, out);
  assert.deepEqual(rpc.sent.map((s) => s.nonce), [0, 1]);
});

test("refuses lists that do not match", async (t) => {
  const rpc = await fakeRpc();
  t.after(rpc.close);
  const { code, out } = await runOnce([rpc.url], { settings: { ORACLE_ADDRESS: `${VAULT},${VAULT}` } });
  assert.equal(code, 1);
  assert.match(out, /one vault for each oracle/);
});

test("splits a scan that has too many events", async (t) => {
  const rpc = await fakeRpc({ maxLogBlocks: 10 });
  t.after(rpc.close);
  const { code, out } = await runOnce([rpc.url]);
  assert.equal(code, 0, out);
  const blocks = rpc.ranges.flatMap(([from, to]) => Array.from({ length: to - from + 1 }, (_, i) => from + i));
  assert.deepEqual(blocks, Array.from({ length: 21 }, (_, i) => 4980 + i), "every block once, in order");
});

test("a liquidation that fails makes the round unhealthy", async (t) => {
  const rpc = await fakeRpc({ saleWorks: false });
  t.after(rpc.close);
  const { code, out } = await runOnce([rpc.url], { borrowers: [GOOD] });
  assert.equal(code, 1);
  assert.match(out, /could not be checked or liquidated/);
});

test("a full sale blocked by its floor falls back to a partial tranche", async (t) => {
  const rpc = await fakeRpc({ fullSaleBlocked: true, partialCloseBps: 5000 });
  t.after(rpc.close);
  const { code, out } = await runOnce([rpc.url], { borrowers: [GOOD] });
  assert.equal(code, 0, out);
  assert.match(out, /trying a partial tranche/);
  assert.deepEqual(rpc.sent.map((s) => s.name), ["poke", "liquidatePartial"]);
});

test("a long scan keeps recording prices", async (t) => {
  const rpc = await fakeRpc();
  t.after(rpc.close);
  const { code, out } = await runOnce([rpc.url], { settings: { START_BLOCK: "1", CHUNKS_PER_POKE: "2" } });
  assert.equal(code, 0, out);
  assert.ok(rpc.sent.filter((s) => s.name === "poke").length > 1, out);
});

test("a vault with another oracle is not liquidated, but prices are still recorded", async (t) => {
  const rpc = await fakeRpc({ oracleOf: GOOD });
  t.after(rpc.close);
  const { code, out } = await runOnce([rpc.url], { borrowers: [GOOD] });
  assert.equal(code, 1, "unhealthy, so the heartbeat stops");
  assert.match(out, /check the settings/);
  assert.deepEqual(rpc.sent.map((s) => s.name), ["poke"]);
});

test("saved progress ahead of the chain starts a full scan", async (t) => {
  const rpc = await fakeRpc();
  t.after(rpc.close);
  const state = JSON.stringify({ markets: { [VAULT]: { startBlock: 4000, scannedTo: 9000, borrowers: [GOOD] } } });
  const { code, out } = await runOnce([rpc.url], { state });
  assert.equal(code, 0, out);
  assert.match(out, /ahead of the chain/);
  assert.equal(rpc.ranges[0][0], 4000);
  assert.equal(rpc.ranges.at(-1)[1], 5000);
});

test("a START_BLOCK in the future is an unhealthy round", async (t) => {
  const rpc = await fakeRpc();
  t.after(rpc.close);
  const { code, out } = await runOnce([rpc.url], { settings: { START_BLOCK: "9000" } });
  assert.equal(code, 1);
  assert.match(out, /is in the future/);
});

test("a price that fails during a scan makes the round unhealthy", async (t) => {
  const rpc = await fakeRpc({ maxSent: 1 });
  t.after(rpc.close);
  const { code, out } = await runOnce([rpc.url], { settings: { START_BLOCK: "1", CHUNKS_PER_POKE: "3" } });
  assert.equal(code, 1, out);
  assert.match(out, /could not be recorded during the scan/);
});

// ---- Literal-NFT vaults ----

const nftSettings = { NFT_VAULT_ADDRESS: NFTVAULT, NFT_START_BLOCK: "4000" };
const nftState = (borrowers) =>
  JSON.stringify({
    markets: { [VAULT]: { startBlock: 4000, scannedTo: 4999, borrowers: [] } },
    nftMarkets: { [NFTVAULT]: { startBlock: 4000, scannedTo: 4999, borrowers } },
  });

test("liquidates a WIRED NFT position, quoting 1 token per NFT, and skips dust", async (t) => {
  const rpc = await fakeRpc({ nftKind: 0, referenceBps: 10_000, positionCount: 2 });
  t.after(rpc.close);
  const { code, out } = await runOnce([rpc.url], { settings: nftSettings, state: nftState([DUST, GOOD]) });
  assert.equal(code, 0, out);
  assert.match(out, /kind=WIRED/);
  assert.deepEqual(rpc.sent.map((s) => s.name), ["poke", "liquidate"]);
  assert.equal(rpc.sent[1].to, NFTVAULT);
  assert.equal(rpc.sent[1].args[0].toLowerCase(), GOOD);
  assert.equal(rpc.sent[1].args[1], (ETH * 98n) / 100n, "minProceeds is the quote less 2% slippage");
  const quote = rpc.calls.find((c) => c.name === "quoteSell");
  assert.equal(quote.args[0], 2n * ETH, "2 NFTs redeem for 2 WIRED");
});

test("quotes 0.95 token per NFT for a SIPHON position", async (t) => {
  const rpc = await fakeRpc({ nftKind: 2, referenceBps: 9_500, positionCount: 2 });
  t.after(rpc.close);
  const { code, out } = await runOnce([rpc.url], { settings: nftSettings, state: nftState([GOOD]) });
  assert.equal(code, 0, out);
  assert.match(out, /kind=SIPHON/);
  assert.deepEqual(rpc.sent.map((s) => s.name), ["poke", "liquidate"]);
  const quote = rpc.calls.find((c) => c.name === "quoteSell");
  assert.equal(quote.args[0], (19n * ETH) / 10n, "2 creatures surface for 1.9 SIPHON");
});

test("starts a QUOTRON auction for a liquidatable position", async (t) => {
  const rpc = await fakeRpc({ nftKind: 1, auctionStart: 0 });
  t.after(rpc.close);
  const { code, out } = await runOnce([rpc.url], { settings: nftSettings, state: nftState([GOOD]) });
  assert.equal(code, 0, out);
  assert.match(out, /starting auction/);
  assert.deepEqual(rpc.sent.map((s) => s.name), ["poke", "startAuction"]);
  assert.equal(rpc.sent[1].to, NFTVAULT);
  assert.equal(rpc.sent[1].args[0].toLowerCase(), GOOD);
});

test("leaves a live QUOTRON auction alone, and the round stays healthy", async (t) => {
  const rpc = await fakeRpc({ nftKind: 1, auctionStart: 1500, auctionDuration: 1000 }); // chain clock is 2000
  t.after(rpc.close);
  const { code, out } = await runOnce([rpc.url], { settings: nftSettings, state: nftState([GOOD]) });
  assert.equal(code, 0, out);
  assert.match(out, /auction active/);
  assert.deepEqual(rpc.sent.map((s) => s.name), ["poke"]);
});

test("restarts an expired QUOTRON auction", async (t) => {
  const rpc = await fakeRpc({ nftKind: 1, auctionStart: 500, auctionDuration: 1000 }); // expired at 1500, clock is 2000
  t.after(rpc.close);
  const { code, out } = await runOnce([rpc.url], { settings: nftSettings, state: nftState([GOOD]) });
  assert.equal(code, 0, out);
  assert.match(out, /restarting expired auction/);
  assert.deepEqual(rpc.sent.map((s) => s.name), ["poke", "startAuction"]);
});

test("discovers NFT borrowers from Borrowed events and saves them in the state file", async (t) => {
  const rpc = await fakeRpc({ nftKind: 0, nftBorrowed: [GOOD] });
  t.after(rpc.close);
  const { code, out, stateFile } = await runOnce([rpc.url], { settings: nftSettings, state: nftState([]) });
  assert.equal(code, 0, out);
  assert.match(out, /new borrower/);
  assert.deepEqual(rpc.sent.map((s) => s.name), ["poke", "liquidate"]);
  const saved = JSON.parse(readFileSync(stateFile, "utf8"));
  assert.deepEqual(saved.nftMarkets[NFTVAULT].borrowers.map((b) => b.toLowerCase()), [GOOD]);
});

test("an NFT vault on an oracle the keeper does not poke is not liquidated", async (t) => {
  const rpc = await fakeRpc({ nftKind: 0, nftOracleOf: GOOD });
  t.after(rpc.close);
  const { code, out } = await runOnce([rpc.url], { settings: nftSettings, state: nftState([GOOD]) });
  assert.equal(code, 1, "unhealthy, so the heartbeat stops");
  assert.match(out, /not in ORACLE_ADDRESS/);
  assert.deepEqual(rpc.sent.map((s) => s.name), ["poke"]);
});

test("refuses NFT settings that do not match", async (t) => {
  const rpc = await fakeRpc();
  t.after(rpc.close);
  const { code, out } = await runOnce([rpc.url], { settings: { NFT_VAULT_ADDRESS: NFTVAULT } });
  assert.equal(code, 1);
  assert.match(out, /NFT_START_BLOCK must be/);
});

test("dry run reports the auction it would start and sends nothing", async (t) => {
  const rpc = await fakeRpc({ nftKind: 1, auctionStart: 0 });
  t.after(rpc.close);
  const { code, out } = await runOnce([rpc.url], {
    settings: { ...nftSettings, DRY_RUN: "1" },
    state: nftState([GOOD]),
  });
  assert.equal(code, 0, out);
  assert.match(out, /DRY_RUN: would start auction/);
  assert.deepEqual(rpc.sent, []);
});
