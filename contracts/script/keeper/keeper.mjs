// InkVault keeper: keeps the oracle fresh and liquidates positions that are over the threshold.
// See README.md for the environment variables. Flags: --once runs a single round and exits.

import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import {
  Contract,
  FetchRequest,
  JsonRpcProvider,
  Network,
  Transaction,
  Wallet,
  formatEther,
  formatUnits,
  getAddress,
  isAddress,
  parseEther,
  parseUnits,
} from "ethers";

const ORACLE_ABI = [
  "function poke()",
  "function price() view returns (uint256 wethPerUnit, bool safe)",
  "function liquidationPrice() view returns (uint256 wethPerUnit, bool ready)",
  "function lastObservation() view returns (uint256)",
  "function MIN_INTERVAL() view returns (uint256)",
];
const VAULT_ABI = [
  "function isLiquidatable(address) view returns (bool)",
  "function collateralOf(address) view returns (uint256)",
  "function liquidator() view returns (address)",
  "function pool() view returns (address)",
  "function oracle() view returns (address)",
  "function liquidate(address borrower, uint256 minWethOut)",
  "function liquidatePartial(address borrower, uint256 minWethOut)",
  "function partialCloseBps() view returns (uint16)",
  "event Borrowed(address indexed borrower, uint256 amount)",
  "error NotLiquidatable()",
  "error OracleUnsafe()",
  "error Slippage(uint256 wethOut, uint256 minWethOut)",
];
const POOL_ABI = ["function debtOf(address) view returns (uint256)"];
const LIQUIDATOR_ABI = ["function quoteSell(uint256 amountIn) view returns (uint256)"];

const LOG_CHUNK = 1000; // the public Ink RPC refuses wider eth_getLogs ranges
const REORG_OVERLAP = 20;
const MAX_RPC_LAG = 1000; // blocks
const CHUNKS_PER_POKE = Number(process.env.CHUNKS_PER_POKE ?? 200); // about 20 seconds of scanning
const CHAIN_ID = 57073;
const DEFAULT_RPCS = "https://rpc-gel.inkonchain.com,https://rpc-qnd.inkonchain.com";
const RPC_TIMEOUT_MS = 10_000;
const READ_CHUNK = 50;
const NONCE_MEMORY_MS = 60_000;
const TX_ATTEMPTS = 3; // each attempt after the first replaces the transaction with a higher fee
const TX_WAIT_MS = Number(process.env.TX_WAIT_MS ?? 30_000);
const TX_POLL_MS = 1_000;
const LOW_BALANCE = parseEther("0.003"); // about five days of pokes
const MIN_DEBT = parseEther("0.0001"); // leftovers of a partial repayment: the reward does not cover gas
const SLIPPAGE_BPS = 200n;

const env = process.env;
const once = process.argv.includes("--once");
const dryRun = env.DRY_RUN === "1" || env.DRY_RUN === "true";
const checkSec = positive("CHECK_INTERVAL_SEC", 30);
const pokeSec = positive("POKE_INTERVAL_SEC", 60);
const maxFee = parseUnits(String(positive("MAX_FEE_GWEI", 1)), "gwei");
const rpcUrls = (env.INK_RPC_URL || DEFAULT_RPCS).split(",").map((u) => u.trim()).filter(Boolean);

function fail(msg) {
  console.error(`[keeper] ${msg}`);
  process.exit(1);
}

function positive(name, fallback) {
  const n = Number(env[name] ?? fallback);
  if (!(n > 0)) fail(`${name} must be a positive number`);
  return n;
}

const list = (name) => (env[name] ?? "").split(",").map((v) => v.trim()).filter(Boolean);

function addresses(name) {
  return list(name).map((v) => {
    if (!isAddress(v)) fail(`${name} must hold addresses, separated by commas`);
    return getAddress(v);
  });
}

// Every log line passes through scrub(), which removes RPC URLs (they may hold an API key) and the key (with
// or without 0x, any case) in case an error ever echoes it. The key itself is never passed to a log call.
const secret = env.KEEPER_PRIVATE_KEY?.trim();
const secretHex = secret?.replace(/^0x/i, "").toLowerCase();
function scrub(text) {
  let s = String(text);
  for (const url of rpcUrls) s = s.replaceAll(url, "[rpc]");
  if (secretHex && secretHex.length >= 32) {
    let i;
    while ((i = s.toLowerCase().indexOf(secretHex)) !== -1) s = s.slice(0, i) + "[redacted]" + s.slice(i + secretHex.length);
  }
  return s;
}
function log(...args) {
  console.log(new Date().toISOString(), ...args.map(scrub));
}
function logError(prefix, err) {
  const msg = err?.revert?.name ?? err?.shortMessage ?? err?.reason ?? err?.message ?? err;
  console.error(new Date().toISOString(), "ERROR", prefix, scrub(msg));
}
const fmt = (wei) => Number(formatEther(wei)).toFixed(6);

/** One provider over all RPC URLs: each request goes to the first URL that answers. */
function connect() {
  const fetchUrl = FetchRequest.createGetUrlFunc();
  const request = new FetchRequest(rpcUrls[0]);
  request.timeout = RPC_TIMEOUT_MS;
  request.getUrlFunc = async (original, signal) => {
    for (const [i, url] of rpcUrls.entries()) {
      const isLast = i === rpcUrls.length - 1;
      try {
        const attempt = original.clone();
        attempt.url = url;
        const response = await fetchUrl(attempt, signal);
        if (isLast || (response.statusCode < 500 && response.statusCode !== 429)) return response;
      } catch (err) {
        if (isLast) throw err;
      }
    }
  };
  const network = Network.from(CHAIN_ID);
  // No cache: a transaction count from a moment ago would reuse a nonce that was just mined.
  return new JsonRpcProvider(request, network, { staticNetwork: network, cacheTimeout: -1 });
}

const provider = connect();
let signer = null;
if (!dryRun) {
  if (!secret) fail("KEEPER_PRIVATE_KEY is required unless DRY_RUN=1");
  try {
    signer = new Wallet(secret, provider);
  } catch {
    fail("KEEPER_PRIVATE_KEY is not a valid private key"); // never print the value
  }
}

// ---- Markets ----

// The settings are lists: the first oracle goes with the first vault and the first block, and so on. One process
// serves all markets, because two processes sharing a wallet would compete for its nonces.
const oracles = addresses("ORACLE_ADDRESS");
const vaults = addresses("VAULT_ADDRESS");
const startBlocks = list("START_BLOCK").map(Number);
if (oracles.length === 0) fail("ORACLE_ADDRESS must be set to an address");
if (vaults.length > 0) {
  if (vaults.length !== oracles.length) fail("VAULT_ADDRESS needs one vault for each oracle, in the same order");
  if (startBlocks.length !== vaults.length || !startBlocks.every((b) => Number.isInteger(b) && b > 0)) {
    fail("START_BLOCK must be the block each vault was deployed in, in the same order");
  }
}
const runner = signer ?? provider;
const markets = oracles.map((oracleAddr, i) => ({
  name: oracles.length > 1 ? `[${(vaults[i] ?? oracleAddr).slice(0, 8)}] ` : "",
  oracleAddr,
  vaultAddr: vaults[i] ?? null,
  oracle: new Contract(oracleAddr, ORACLE_ABI, runner),
  vault: vaults[i] ? new Contract(vaults[i], VAULT_ABI, runner) : null,
  startBlock: startBlocks[i],
  scannedTo: startBlocks[i] - 1,
  borrowers: new Set(),
}));

// ---- Borrower discovery ----

// Progress is saved so a restart does not scan the chain from the deployment again.
const stateFile = env.STATE_FILE ?? "keeper-state.json";
if (vaults.length > 0) {
  let saved = {};
  try {
    saved = JSON.parse(readFileSync(stateFile, "utf8"));
  } catch (err) {
    if (err.code !== "ENOENT") logError(`ignoring ${stateFile}, scanning again:`, err);
  }
  for (const m of markets) {
    const old = saved.markets?.[m.vaultAddr];
    if (!old || old.startBlock !== m.startBlock) continue;
    try {
      // Validate a market's entry before using any of it. A damaged one is scanned again; the others are kept.
      const borrowers = new Set(old.borrowers.map((b) => getAddress(b)));
      if (!Number.isInteger(old.scannedTo)) throw new Error("scannedTo is not a number");
      Object.assign(m, { scannedTo: old.scannedTo, borrowers });
    } catch (err) {
      logError(`${m.name}ignoring its entry in ${stateFile}, scanning again:`, err);
    }
  }
}

function saveState() {
  const entries = markets.map((m) => [
    m.vaultAddr,
    { startBlock: m.startBlock, scannedTo: m.scannedTo, borrowers: [...m.borrowers] },
  ]);
  writeFileSync(`${stateFile}.tmp`, JSON.stringify({ markets: Object.fromEntries(entries) }));
  renameSync(`${stateFile}.tmp`, stateFile);
}

/** Borrowed events in a range. If there are too many for the RPC, asks for each half on its own. */
async function borrowedEvents(vault, from, to) {
  try {
    return await vault.queryFilter("Borrowed", from, to);
  } catch (err) {
    const text = `${err?.error?.message ?? ""} ${err?.message ?? ""}`;
    if (from === to || !/exceed|too many|limit|max results|range/i.test(text)) throw err;
    const middle = Math.floor((from + to) / 2);
    return [...(await borrowedEvents(vault, from, middle)), ...(await borrowedEvents(vault, middle + 1, to))];
  }
}

async function discoverBorrowers(market) {
  const { vault, startBlock, borrowers, name } = market;
  const head = await provider.getBlockNumber();
  if (startBlock > head) throw new Error(`START_BLOCK ${startBlock} is in the future, the chain is at ${head}`);
  // An RPC can be a little behind, but progress far ahead of the chain is wrong and would hide every new borrower.
  if (market.scannedTo > head + MAX_RPC_LAG) {
    logError(`${name}saved progress is ahead of the chain (${market.scannedTo} > ${head}), scanning again`, "");
    market.scannedTo = startBlock - 1;
  }
  let pricesOk = true;
  let from = Math.max(startBlock, market.scannedTo + 1 - REORG_OVERLAP);
  for (let chunk = 1; from <= head; chunk++) {
    // A long scan must not leave a gap in the prices.
    if (chunk % CHUNKS_PER_POKE === 0 && (await pokeAll()).includes(false)) pricesOk = false;
    const to = Math.min(from + LOG_CHUNK - 1, head);
    for (const event of await borrowedEvents(vault, from, to)) {
      const who = getAddress(event.args.borrower);
      if (!borrowers.has(who)) log(`${name}new borrower ${who}`);
      borrowers.add(who);
    }
    market.scannedTo = to;
    from = to + 1;
  }
  saveState();
  if (!pricesOk) throw new Error("some prices could not be recorded during the scan");
}

// ---- Transactions ----

let lastMined = null; // { next, at }: the nonce after our newest mined transaction, and when we saw it
let lastSent = null; // nonce and fees of the newest broadcast, to outbid it if it gets stuck

/**
 * Fees for `nonce`: the market price, and at least 25% above anything we already sent with that nonce. Never above
 * MAX_FEE_GWEI, so a broken or hostile RPC cannot make the keeper burn its balance.
 */
async function feesFor(nonce) {
  const market = await provider.getFeeData();
  let maxFeePerGas = market.maxFeePerGas ?? market.gasPrice;
  let maxPriorityFeePerGas = market.maxPriorityFeePerGas ?? 0n;
  if (lastSent?.nonce === nonce) {
    const outbid = (fee) => (fee * 125n) / 100n + 1n;
    const max = (a, b) => (a > b ? a : b);
    maxFeePerGas = max(maxFeePerGas, outbid(lastSent.maxFeePerGas));
    maxPriorityFeePerGas = max(maxPriorityFeePerGas, outbid(lastSent.maxPriorityFeePerGas));
  }
  if (maxFeePerGas > maxFee) {
    log(`WARNING: the fee is limited to MAX_FEE_GWEI (${formatUnits(maxFee, "gwei")}), the RPC asked for more`);
    maxFeePerGas = maxFee;
  }
  if (maxPriorityFeePerGas > maxFeePerGas) maxPriorityFeePerGas = maxFeePerGas;
  return { maxFeePerGas, maxPriorityFeePerGas };
}

/**
 * The next nonce to use. A node behind the others can still answer with the count from before our last transaction, and
 * the network refuses a nonce twice. Our own memory wins for a minute; after that the chain is right, even if a
 * reorganisation dropped the transaction.
 */
async function nextNonce() {
  const count = await provider.getTransactionCount(signer.address, "latest");
  return lastMined && Date.now() - lastMined.at < NONCE_MEMORY_MS ? Math.max(count, lastMined.next) : count;
}

/** Polls for the receipt of any of `hashes`. A failed read is retried, not thrown. */
async function waitForAny(hashes) {
  const deadline = Date.now() + TX_WAIT_MS;
  let readError;
  while (Date.now() < deadline) {
    try {
      for (const hash of hashes) {
        const receipt = await provider.getTransactionReceipt(hash);
        if (receipt) return receipt;
      }
    } catch (err) {
      readError = err;
    }
    await sleep(TX_POLL_MS);
  }
  if (readError) logError("receipt read failed:", readError);
  return null;
}

/**
 * Sends one transaction and waits for it. It always uses the next unmined nonce, so a stuck transaction is
 * replaced with a higher fee instead of blocking everything after it.
 */
async function send(name, contract, method, args) {
  await contract[method].staticCall(...args); // surface reverts before paying gas
  const call = await contract[method].populateTransaction(...args);
  const gasLimit = ((await contract[method].estimateGas(...args)) * 3n) / 2n; // costs vary between blocks
  let nonce = await nextNonce();
  const hashes = [];
  for (let i = 0; i < TX_ATTEMPTS; i++) {
    const fees = await feesFor(nonce);
    const signed = await signer.signTransaction({ ...call, from: undefined, type: 2, chainId: CHAIN_ID, nonce, gasLimit, ...fees });
    const { hash } = Transaction.from(signed);
    hashes.push(hash);
    lastSent = { nonce, ...fees };
    let usedNonce = false;
    try {
      await provider.send("eth_sendRawTransaction", [signed]);
      log(`${name} sent ${hash}`);
    } catch (err) {
      // It may have reached the network anyway, so still look for its receipt.
      logError(`${name} broadcast:`, err);
      usedNonce = err.code === "NONCE_EXPIRED";
    }
    const receipt = await waitForAny(hashes);
    if (receipt) {
      lastMined = { next: nonce + 1, at: Date.now() };
      if (receipt.status !== 1) throw new Error(`reverted in block ${receipt.blockNumber}`);
      log(`${name} mined in block ${receipt.blockNumber}`);
      return;
    }
    // Something else took this nonce, so trying it again can never work.
    if (usedNonce) nonce = Math.max(nonce + 1, await nextNonce());
  }
  throw new Error(`not mined after ${TX_ATTEMPTS} attempts`);
}

async function pokeIfDue({ oracle, name }) {
  const [last, minInterval, block] = await Promise.all([
    oracle.lastObservation(),
    oracle.MIN_INTERVAL(),
    provider.getBlock("latest"),
  ]);
  const age = Number(BigInt(block.timestamp) - last);
  if (age < Math.max(pokeSec, Number(minInterval))) return;
  if (dryRun) log(`${name}DRY_RUN: would poke (last observation ${age}s old)`);
  else await send(`${name}poke`, oracle, "poke", []);
}

async function liquidate({ vault, name }, borrower) {
  const collateral = await vault.collateralOf(borrower);
  const liquidator = new Contract(await vault.liquidator(), LIQUIDATOR_ABI, provider);
  const quote = await liquidator.quoteSell(collateral);
  const minOut = (quote * (10_000n - SLIPPAGE_BPS)) / 10_000n;
  log(`${name}LIQUIDATABLE ${borrower} collateral=${fmt(collateral)} quote=${fmt(quote)} ETH`);
  if (dryRun) return log(`DRY_RUN: would liquidate ${borrower}`);
  try {
    await send(`${name}liquidation of ${borrower}`, vault, "liquidate", [borrower, minOut]);
  } catch (err) {
    // A full sale that cannot clear its floor (a crash: spot far below the TWAP) must not leave
    // the position stuck until the average catches down. Sell one partial tranche instead, if
    // the vault has them enabled. The contract enforces the tranche size, floor and cooldown;
    // this only sizes the quote for the keeper's own slippage limit. A vault deployed before
    // partial liquidations has no such getter, and that read failing keeps the original error.
    const closeBps = await vault.partialCloseBps().catch(() => 0n);
    if (!closeBps) throw err;
    logError(`${name}full liquidation of ${borrower} failed, trying a partial tranche:`, err);
    const tranche = (collateral * BigInt(closeBps)) / 10_000n;
    const trancheQuote = await liquidator.quoteSell(tranche);
    const trancheMinOut = (trancheQuote * (10_000n - SLIPPAGE_BPS)) / 10_000n;
    await send(`${name}partial liquidation of ${borrower}`, vault, "liquidatePartial", [borrower, trancheMinOut]);
  }
}

/** Runs `read` for every item in small batches. Failed reads are logged and left out. */
async function readEach(items, label, read) {
  const found = [];
  let failures = 0;
  let firstError;
  for (let i = 0; i < items.length; i += READ_CHUNK) {
    const chunk = items.slice(i, i + READ_CHUNK);
    const results = await Promise.allSettled(chunk.map(read));
    results.forEach((r, j) => {
      if (r.status === "fulfilled") found.push([chunk[j], r.value]);
      else {
        failures++;
        firstError ??= r.reason;
      }
    });
  }
  if (failures) logError(`${label} failed for ${failures} of ${items.length}:`, firstError);
  return found;
}

async function liquidateAll(market) {
  const { vault, oracle, borrowers, name } = market;
  if (borrowers.size === 0) return;
  const pool = new Contract(await vault.pool(), POOL_ABI, provider);
  const [, ready] = await oracle.liquidationPrice();
  // Right after deployment, or after a gap in the pokes, the contract refuses liquidations for 30 minutes.
  if (!ready) throw new Error("the oracle has no 30 minutes of unbroken history yet, nothing can be liquidated");

  const debts = await readEach([...borrowers], `${name}debt read`, (b) => pool.debtOf(b));
  const open = debts.filter(([, debt]) => debt >= MIN_DEBT).sort(([, a], [, b]) => (a < b ? 1 : a > b ? -1 : 0));
  const flags = await readEach(open.map(([b]) => b), `${name}liquidation check`, (b) => vault.isLiquidatable(b));
  // Largest debt first, one at a time: each sale moves the price the next one is quoted at.
  let failed = debts.length < borrowers.size || flags.length < open.length;
  for (const [borrower] of flags.filter(([, yes]) => yes)) {
    if (!(await attempt(`${name}liquidation of ${borrower} failed:`, () => liquidate(market, borrower)))) failed = true;
  }
  // The others were still tried, but the round is not healthy: the heartbeat must stop so that someone looks.
  if (failed) throw new Error("some borrowers could not be checked or liquidated");
}

async function report({ oracle, borrowers, name }) {
  const [[price, safe], [liqPrice, ready]] = await Promise.all([oracle.price(), oracle.liquidationPrice()]);
  log(
    `${name}price=${fmt(price)} safe=${safe} liquidationPrice=${fmt(liqPrice)} ready=${ready} borrowers=${borrowers.size}`,
  );
}

async function checkBalance() {
  if (!signer) return;
  const balance = await provider.getBalance(signer.address);
  const low = LOW_BALANCE * BigInt(markets.length);
  if (balance < low) throw new Error(`keeper balance is ${fmt(balance)} ETH, top it up`);
}

/** Optional dead man's switch: a monitor that alerts when these requests stop. */
async function heartbeat() {
  const response = await fetch(env.HEARTBEAT_URL, { signal: AbortSignal.timeout(RPC_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
}

// ---- Loop ----

/** A failing step is logged and never stops the others or the loop. */
async function attempt(label, step) {
  try {
    await step();
    return true;
  } catch (err) {
    logError(label, err);
    return false;
  }
}

/**
 * The vault must use the oracle we were given. Checked every round, because the owner can change it. A mismatch only
 * stops this market's liquidations: its oracle still gets prices (a new one needs 30 minutes of them before it is
 * put to use) and the other markets carry on.
 */
async function checkPairing(m) {
  if (!m.vault) return;
  const actual = getAddress(await m.vault.oracle());
  if (actual !== m.oracleAddr) throw new Error(`the vault uses oracle ${actual}, not ${m.oracleAddr}: check the settings`);
}

async function pokeAll() {
  const results = [];
  for (const m of markets) results.push(await attempt(`${m.name}poke failed:`, () => pokeIfDue(m)));
  return results;
}

async function round() {
  const results = [];
  // Prices first in every market: a gap there stops loans and liquidations for 30 minutes.
  results.push(...(await pokeAll()));
  for (const m of markets) {
    if (m.vault) {
      results.push(await attempt(`${m.name}borrower scan failed:`, () => discoverBorrowers(m)));
      const paired = await attempt(`${m.name}settings check failed:`, () => checkPairing(m));
      results.push(paired);
      if (paired) results.push(await attempt(`${m.name}liquidation check failed:`, () => liquidateAll(m)));
    }
    results.push(await attempt(`${m.name}report failed:`, () => report(m)));
  }
  results.push(await attempt("balance:", checkBalance));
  const ok = results.every(Boolean);
  if (ok && env.HEARTBEAT_URL) await attempt("heartbeat failed:", heartbeat);
  return ok;
}

// A stray rejection inside a library must not stop the keeper.
process.on("unhandledRejection", (err) => logError("background:", err));

for (const m of markets) log(`market oracle=${m.oracleAddr} vault=${m.vaultAddr ?? "-"}`);
log(`keeper start: check=${checkSec}s poke=${pokeSec}s dryRun=${dryRun} signer=${signer?.address ?? "-"}`);
if (once) {
  process.exit((await round()) ? 0 : 1);
}
for (;;) {
  await round();
  await sleep(checkSec * 1000);
}
