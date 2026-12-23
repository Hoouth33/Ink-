// Inkwell keeper: keeps the oracle fresh and liquidates positions that are over the threshold.
// See README.md for the environment variables. Flags: --once runs a single round and exits.

import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { Contract, JsonRpcProvider, Wallet, formatEther, getAddress, isAddress, parseEther } from "ethers";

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
  "function liquidate(address borrower, uint256 minWethOut)",
  "event Borrowed(address indexed borrower, uint256 amount)",
  "error NotLiquidatable()",
  "error OracleUnsafe()",
  "error Slippage(uint256 wethOut, uint256 minWethOut)",
];
const LIQUIDATOR_ABI = ["function quoteSell(uint256 amountIn) view returns (uint256)"];

const LOG_CHUNK = 1000; // the public Ink RPC refuses wider eth_getLogs ranges
const REORG_OVERLAP = 20;
const TX_TIMEOUT_MS = 60_000;
const LOW_BALANCE = parseEther("0.002");
const SLIPPAGE_BPS = 200n;

const env = process.env;
const once = process.argv.includes("--once");
const dryRun = env.DRY_RUN === "1" || env.DRY_RUN === "true";
const checkSec = positive("CHECK_INTERVAL_SEC", 30);
const pokeSec = positive("POKE_INTERVAL_SEC", 60);
const rpcUrl = env.INK_RPC_URL ?? "https://rpc-gel.inkonchain.com";

function fail(msg) {
  console.error(`[keeper] ${msg}`);
  process.exit(1);
}

function positive(name, fallback) {
  const n = Number(env[name] ?? fallback);
  if (!(n > 0)) fail(`${name} must be a positive number`);
  return n;
}

function requireAddress(name) {
  const v = env[name];
  if (!v || !isAddress(v)) fail(`${name} must be set to an address`);
  return getAddress(v);
}

// Every log line passes through scrub(), which removes the key (with or without 0x, any case) in case an
// error ever echoes it. The key itself is never passed to a log call.
const secret = env.KEEPER_PRIVATE_KEY?.trim();
const secretHex = secret?.replace(/^0x/i, "").toLowerCase();
function scrub(text) {
  let s = String(text);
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

const provider = new JsonRpcProvider(rpcUrl);
const oracleAddr = requireAddress("ORACLE_ADDRESS");
const vaultAddr = env.VAULT_ADDRESS ? requireAddress("VAULT_ADDRESS") : null;
const startBlock = Number(env.START_BLOCK);
if (vaultAddr && !(Number.isInteger(startBlock) && startBlock > 0)) {
  fail("START_BLOCK must be the block the vault was deployed in");
}

let signer = null;
if (!dryRun) {
  if (!secret) fail("KEEPER_PRIVATE_KEY is required unless DRY_RUN=1");
  try {
    signer = new Wallet(secret, provider);
  } catch {
    fail("KEEPER_PRIVATE_KEY is not a valid private key"); // never print the value
  }
}
const oracle = new Contract(oracleAddr, ORACLE_ABI, signer ?? provider);
const vault = vaultAddr ? new Contract(vaultAddr, VAULT_ABI, signer ?? provider) : null;

// ---- Borrower discovery ----

// Progress is saved so a restart does not scan the chain from the vault's deployment again.
const stateFile = env.STATE_FILE ?? "keeper-state.json";
let scannedTo = startBlock - 1;
const borrowers = new Set();
if (vault) {
  try {
    const saved = JSON.parse(readFileSync(stateFile, "utf8"));
    if (saved.vault === vaultAddr && saved.startBlock === startBlock) {
      scannedTo = saved.scannedTo;
      for (const b of saved.borrowers) borrowers.add(getAddress(b));
    }
  } catch (err) {
    if (err.code !== "ENOENT") logError(`ignoring ${stateFile}, scanning again:`, err);
  }
}

function saveState() {
  const data = JSON.stringify({ vault: vaultAddr, startBlock, scannedTo, borrowers: [...borrowers] });
  writeFileSync(`${stateFile}.tmp`, data);
  renameSync(`${stateFile}.tmp`, stateFile);
}

async function discoverBorrowers() {
  const head = await provider.getBlockNumber();
  let from = Math.max(startBlock, scannedTo + 1 - REORG_OVERLAP);
  while (from <= head) {
    const to = Math.min(from + LOG_CHUNK - 1, head);
    for (const event of await vault.queryFilter("Borrowed", from, to)) {
      const who = getAddress(event.args.borrower);
      if (!borrowers.has(who)) log(`new borrower ${who}`);
      borrowers.add(who);
    }
    scannedTo = to;
    from = to + 1;
  }
  saveState();
}

// ---- Transactions ----

async function send(name, contract, method, args) {
  await contract[method].staticCall(...args); // surface reverts before paying gas
  const tx = await contract[method](...args);
  log(`${name} sent ${tx.hash}`);
  const receipt = await tx.wait(1, TX_TIMEOUT_MS);
  log(`${name} mined in block ${receipt.blockNumber}`);
}

async function pokeIfDue() {
  const [last, minInterval, block] = await Promise.all([
    oracle.lastObservation(),
    oracle.MIN_INTERVAL(),
    provider.getBlock("latest"),
  ]);
  const age = Number(BigInt(block.timestamp) - last);
  if (age < Math.max(pokeSec, Number(minInterval))) return;
  if (dryRun) log(`DRY_RUN: would poke (last observation ${age}s old)`);
  else await send("poke", oracle, "poke", []);
}

async function liquidate(borrower) {
  const collateral = await vault.collateralOf(borrower);
  const liquidator = new Contract(await vault.liquidator(), LIQUIDATOR_ABI, provider);
  const quote = await liquidator.quoteSell(collateral);
  const minOut = (quote * (10_000n - SLIPPAGE_BPS)) / 10_000n;
  log(`LIQUIDATABLE ${borrower} collateral=${fmt(collateral)} WIRED quote=${fmt(quote)} ETH`);
  if (dryRun) log(`DRY_RUN: would liquidate ${borrower}`);
  else await send(`liquidation of ${borrower}`, vault, "liquidate", [borrower, minOut]);
}

async function liquidateAll() {
  const list = [...borrowers];
  const flags = await Promise.all(list.map((b) => vault.isLiquidatable(b)));
  // One at a time: each sale moves the price the next one is quoted at.
  for (const borrower of list.filter((_, i) => flags[i])) {
    await attempt(`liquidation of ${borrower} failed:`, () => liquidate(borrower));
  }
}

async function report() {
  const [[price, safe], [liqPrice, ready]] = await Promise.all([oracle.price(), oracle.liquidationPrice()]);
  log(
    `price=${fmt(price)} safe=${safe} liquidationPrice=${fmt(liqPrice)} ready=${ready} borrowers=${borrowers.size}`,
  );
  if (!signer) return;
  const balance = await provider.getBalance(signer.address);
  if (balance < LOW_BALANCE) log(`WARNING: keeper balance is ${fmt(balance)} ETH, top it up`);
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

async function round() {
  const results = [await attempt("poke failed:", pokeIfDue)];
  if (vault) {
    results.push(await attempt("borrower scan failed:", discoverBorrowers));
    results.push(await attempt("liquidation check failed:", liquidateAll));
  }
  results.push(await attempt("report failed:", report));
  return results.every(Boolean);
}

log(
  `keeper start: oracle=${oracleAddr} vault=${vaultAddr ?? "-"} check=${checkSec}s poke=${pokeSec}s ` +
    `dryRun=${dryRun} signer=${signer?.address ?? "-"}`,
);
if (once) {
  process.exit((await round()) ? 0 : 1);
}
for (;;) {
  await round();
  await sleep(checkSec * 1000);
}
