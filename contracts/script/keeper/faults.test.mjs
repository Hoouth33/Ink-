// Runs the real keeper against a fake RPC that misbehaves. No network, no Foundry: npm test

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Interface, Transaction, ZeroHash, getAddress, toQuantity } from "ethers";

const KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d"; // anvil #1, public test key
const VAULT = getAddress("0x" + "aa".repeat(20));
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
  "function debtOf(address) view returns (uint256)",
  "function liquidate(address,uint256)",
  "function quoteSell(uint256) view returns (uint256)",
]);
const rpcError = (message) => Object.assign(new Error(message), { code: -32005 });

/** `minesAt(sent)` decides whether the newest transaction is mined; `receiptFailures` breaks receipt reads. */
async function fakeRpc({ receiptFailures = 0, minesAt = () => true, oracleReady = true, status = 200, gasPrice = 1000 } = {}) {
  const sent = [];
  const mined = new Map();
  let requests = 0;
  const call = (data) => {
    const f = abi.parseTransaction({ data });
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
      case "quoteSell": return out(ETH);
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
      case "eth_getLogs": return [];
      case "eth_getTransactionCount": return toQuantity(new Set([...mined.values()].map((t) => t.nonce)).size);
      case "eth_call": return call(params[0].data ?? params[0].input);
      case "eth_sendRawTransaction": {
        const tx = Transaction.from(params[0]);
        sent.push({ name: abi.parseTransaction(tx).name, args: abi.parseTransaction(tx).args, nonce: tx.nonce, maxFee: tx.maxFeePerGas, tip: tx.maxPriorityFeePerGas, hash: tx.hash });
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
  return { url, sent, requests: () => requests, close: () => server.close() };
}

function runOnce(urls, { borrowers = [], state } = {}) {
  const stateFile = join(mkdtempSync(join(tmpdir(), "keeper-test-")), "state.json");
  writeFileSync(stateFile, state ?? JSON.stringify({ vault: VAULT, startBlock: 4000, scannedTo: 4999, borrowers }));
  const child = spawn(process.execPath, [fileURLToPath(new URL("keeper.mjs", import.meta.url)), "--once"], {
    env: { INK_RPC_URL: urls.join(","), KEEPER_PRIVATE_KEY: KEY, ORACLE_ADDRESS: VAULT, VAULT_ADDRESS: VAULT, START_BLOCK: "4000", STATE_FILE: stateFile, TX_WAIT_MS: "2500" },
  });
  let out = "";
  for (const s of [child.stdout, child.stderr]) s.on("data", (d) => (out += d));
  return new Promise((ok) =>
    child.on("close", (code) => {
      assert.ok(!out.includes(KEY.slice(2)), "the key never appears in the logs");
      assert.ok(!out.includes("secret-api-key"), "the RPC URL never appears in the logs");
      ok({ code, out });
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
    state: JSON.stringify({ vault: VAULT, startBlock: 4000, scannedTo: 4999, borrowers: [GOOD, "nope"] }),
  });
  assert.match(out, /scanning again/);
  assert.match(out, /borrowers=0/);
  assert.equal(code, 0, out);
});
