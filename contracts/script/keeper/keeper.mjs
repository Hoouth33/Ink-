// Inkwell keeper: pokes InkwellOracle every few minutes and lists liquidatable positions.
//
// Env (see README.md):
//   INK_RPC_URL          RPC endpoint (default: public Ink RPC)
//   KEEPER_PRIVATE_KEY   key that pays for poke() gas. Never logged. Optional with DRY_RUN=1.
//   ORACLE_ADDRESS       InkwellOracle
//   VAULT_ADDRESS        InkwellVault (optional: without it, only pokes)
//   BORROWERS            comma-separated borrower addresses, and/or
//   BORROWERS_FILE       file with one address per line (# comments allowed)
//   POKE_INTERVAL_SEC    seconds between rounds (default 240)
//   DRY_RUN=1            read only, never send a transaction
// Flags: --once  run a single round and exit.

import { readFileSync } from "node:fs";
import { Contract, JsonRpcProvider, Wallet, formatEther, getAddress, isAddress } from "ethers";

const ORACLE_ABI = [
  "function poke()",
  "function price() view returns (uint256 wethPerUnit, bool safe)",
  "function spotPrice() view returns (uint256)",
  "function twapPrice() view returns (uint256)",
  "function lastObservation() view returns (uint256)",
  "function MIN_INTERVAL() view returns (uint256)",
];
const VAULT_ABI = [
  "function isLiquidatable(address) view returns (bool)",
  "function ltvOf(address) view returns (uint256)",
  "function collateralOf(address) view returns (uint256)",
  "function collateralValue(address) view returns (uint256)",
  "function liquidationLtvBps() view returns (uint256)",
];

const env = process.env;
const once = process.argv.includes("--once");
const dryRun = env.DRY_RUN === "1" || env.DRY_RUN === "true";
const intervalSec = Number(env.POKE_INTERVAL_SEC ?? 240);
const rpcUrl = env.INK_RPC_URL ?? "https://rpc-gel.inkonchain.com";

function fail(msg) {
  console.error(`[keeper] ${msg}`);
  process.exit(1);
}

function requireAddress(name) {
  const v = env[name];
  if (!v || !isAddress(v)) fail(`${name} must be set to an address`);
  return getAddress(v);
}

function loadBorrowers() {
  const raw = [];
  if (env.BORROWERS) raw.push(...env.BORROWERS.split(","));
  if (env.BORROWERS_FILE) {
    for (const line of readFileSync(env.BORROWERS_FILE, "utf8").split("\n")) raw.push(line.split("#")[0]);
  }
  const out = new Set();
  for (const r of raw.map((s) => s.trim()).filter(Boolean)) {
    if (!isAddress(r)) fail(`not an address in borrower list: ${r}`);
    out.add(getAddress(r));
  }
  return [...out];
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
  const msg = err?.shortMessage ?? err?.reason ?? err?.message ?? err;
  console.error(new Date().toISOString(), prefix, scrub(msg));
}

const provider = new JsonRpcProvider(rpcUrl);
const oracleAddr = requireAddress("ORACLE_ADDRESS");
const vaultAddr = env.VAULT_ADDRESS ? requireAddress("VAULT_ADDRESS") : null;
const borrowers = loadBorrowers();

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
const vault = vaultAddr ? new Contract(vaultAddr, VAULT_ABI, provider) : null;

const fmt = (wei) => Number(formatEther(wei)).toFixed(6);

async function pokeIfDue() {
  const [last, minInterval, block] = await Promise.all([
    oracle.lastObservation(),
    oracle.MIN_INTERVAL(),
    provider.getBlock("latest"),
  ]);
  const age = BigInt(block.timestamp) - last;
  if (age < minInterval) {
    log(`poke skipped: last observation ${age}s old (< ${minInterval}s)`);
    return;
  }
  if (dryRun) {
    log(`DRY_RUN: would poke (last observation ${age}s old)`);
    return;
  }
  await oracle.poke.staticCall(); // surface reverts before paying gas
  const tx = await oracle.poke();
  log(`poke sent ${tx.hash}`);
  const rcpt = await tx.wait();
  log(`poke mined in block ${rcpt.blockNumber}, status ${rcpt.status}`);
}

async function report() {
  const [[price, safe], spot, twap] = await Promise.all([oracle.price(), oracle.spotPrice(), oracle.twapPrice()]);
  log(`oracle price ${fmt(price)} ETH/WIRED safe=${safe} spot=${fmt(spot)} twap=${fmt(twap)}`);
  if (!vault || borrowers.length === 0) return;

  const liqLtv = await vault.liquidationLtvBps();
  const rows = [];
  for (const b of borrowers) {
    try {
      const [liquidatable, ltv, coll, value] = await Promise.all([
        vault.isLiquidatable(b),
        vault.ltvOf(b),
        vault.collateralOf(b),
        vault.collateralValue(b),
      ]);
      rows.push({ b, liquidatable, ltv, coll, value });
    } catch (err) {
      logError(`read failed for ${b}:`, err);
    }
  }
  const liquidatable = rows.filter((r) => r.liquidatable);
  const ltvStr = (ltv) => (ltv === (1n << 256n) - 1n ? "inf" : `${(Number(ltv) / 100).toFixed(2)}%`);
  log(`positions: ${rows.length} checked, ${liquidatable.length} liquidatable (threshold ${Number(liqLtv) / 100}%)`);
  for (const r of rows.sort((x, y) => (y.ltv > x.ltv ? 1 : y.ltv < x.ltv ? -1 : 0))) {
    log(
      `${r.liquidatable ? "LIQUIDATABLE" : "ok          "} ${r.b} ltv=${ltvStr(r.ltv)} ` +
        `collateral=${fmt(r.coll)} WIRED value=${fmt(r.value)} ETH`,
    );
  }
}

async function round() {
  try {
    await pokeIfDue();
  } catch (err) {
    logError("poke failed:", err);
  }
  try {
    await report();
  } catch (err) {
    logError("report failed:", err);
  }
}

log(
  `keeper start: oracle=${oracleAddr} vault=${vaultAddr ?? "-"} borrowers=${borrowers.length} ` +
    `interval=${intervalSec}s dryRun=${dryRun} signer=${signer ? await signer.getAddress() : "-"}`,
);
await round();
if (!once) {
  setInterval(round, intervalSec * 1000);
}
