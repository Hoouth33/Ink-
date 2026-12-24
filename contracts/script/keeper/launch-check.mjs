// Run after the Safe accepted ownership and BEFORE it signs the batch that opens the protocol.
// Until that first batch, the deploy key could still change anything. This reads the chain and refuses to pass if the
// contracts are not exactly what the deploy script left. It sends nothing and needs no key.
//   cd contracts/script/keeper && node launch-check.mjs ../../launch/check.json

import { readFileSync } from "node:fs";
import { AbiCoder, Contract, JsonRpcProvider, getAddress } from "ethers";

const file = process.argv[2];
if (!file) {
  console.error("Usage: node launch-check.mjs <launch/check.json>");
  process.exit(1);
}
const expected = JSON.parse(readFileSync(file, "utf8"));
const provider = new JsonRpcProvider(process.env.INK_RPC_URL ?? "https://rpc-gel.inkonchain.com", undefined, { cacheTimeout: -1 });
const { pool, vault, oracle, liquidator, poolImpl, vaultImpl } = expected.addresses;

let problems = 0;
function compare(what, actual, wanted) {
  const ok = String(actual).toLowerCase() === String(wanted).toLowerCase();
  if (!ok) problems++;
  console.log(`${ok ? "ok   " : "WRONG"} ${what}${ok ? "" : `: is ${actual}, should be ${wanted}`}`);
}
const read = async (address, signature, type) => {
  const contract = new Contract(address, [`function ${signature}() view returns (${type})`], provider);
  return contract[signature]();
};

if (Number(await provider.send("eth_chainId", [])) !== 57073) throw new Error("not Ink mainnet");

// The strongest check: a deploy key that sent anything after the deployment may have changed something and changed it back.
const nonce = await provider.getTransactionCount(expected.deployer, "latest");
compare("the deploy wallet has sent nothing since the deployment", nonce, expected.nextNonce);

const IMPLEMENTATION = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";
for (const [name, proxy, impl] of [["pool", pool, poolImpl], ["vault", vault, vaultImpl]]) {
  const slot = await provider.getStorage(proxy, IMPLEMENTATION);
  compare(`${name} runs the deployed code`, AbiCoder.defaultAbiCoder().decode(["address"], slot)[0], impl);
}
const safe = new Contract(
  expected.safe,
  ["function getThreshold() view returns (uint256)", "function getOwners() view returns (address[])"],
  provider,
);
// The site tells users that all three owners must approve.
compare("signatures the Safe needs", await safe.getThreshold(), 3);
compare("owners of the Safe", (await safe.getOwners()).length, 3);
const zero = "0x0000000000000000000000000000000000000000";
for (const [name, address] of Object.entries({ pool, vault, oracle, liquidator })) {
  compare(`${name} belongs to the Safe`, await read(address, "owner", "address"), expected.safe);
  compare(`${name} has no other owner waiting`, await read(address, "pendingOwner", "address"), zero);
}
for (const [name, address, signature, type, wanted] of [
  ["pool uses this vault", pool, "vault", "address", vault],
  ["vault uses this pool", vault, "pool", "address", pool],
  ["vault uses this oracle", vault, "oracle", "address", oracle],
  ["vault uses this liquidator", vault, "liquidator", "address", liquidator],
  ["liquidator serves this vault", liquidator, "vault", "address", vault],
  ["vault holds the right token", vault, "collateralToken", "address", expected.token],
  ["oracle prices the right token", oracle, "collateralToken", "address", expected.token],
  ["liquidator sells the right token", liquidator, "collateralToken", "address", expected.token],
  ["nobody can deposit yet", pool, "depositCap", "uint256", 0],
  ["nobody has deposited", pool, "totalAssets", "uint256", 0],
  ["nobody owes anything", pool, "totalDebt", "uint256", 0],
  ["borrowing is closed", vault, "borrowPaused", "bool", true],
  ["collateral is closed", vault, "collateralPaused", "bool", true],
  ["borrowing will be open to everyone", vault, "whitelistEnabled", "bool", expected.restricted],
  ["total debt cap", vault, "globalDebtCap", "uint256", expected.debtCap],
  ["debt cap per wallet", vault, "walletDebtCap", "uint256", "700000000000000000"],
  ["maximum LTV", vault, "maxLtvBps", "uint256", 3500],
  ["liquidation LTV", vault, "liquidationLtvBps", "uint256", 5000],
  ["liquidation reward", vault, "liquidationRewardBps", "uint256", 500],
  ["minimum sale", vault, "minSaleBps", "uint256", 7000],
  ["protocol share of interest", pool, "reserveFactorBps", "uint256", 1500],
  ["base rate", pool, "baseRateApr", "uint256", "20000000000000000"],
  ["rate at the kink", pool, "kinkRateApr", "uint256", "200000000000000000"],
  ["maximum rate", pool, "maxRateApr", "uint256", "1000000000000000000"],
  ["kink", pool, "kinkUtilization", "uint256", "800000000000000000"],
  ["average price window", oracle, "twapWindow", "uint256", 1800],
  ["longest gap between prices", oracle, "maxStaleness", "uint256", 600],
  ["largest price deviation", oracle, "maxDeviationBps", "uint256", 1500],
]) {
  compare(name, await read(address, signature, type), wanted);
}

const [price, priceSafe] = await new Contract(oracle, ["function price() view returns (uint256, bool)"], provider).price();
console.log(`${priceSafe ? "ok   " : "WAIT "} price ${Number(price) / 1e18} ETH${priceSafe ? "" : ", not enough history yet: keep the keeper running for 30 minutes"}`);

if (problems > 0) {
  console.log(`\n${problems} problem(s). DO NOT sign the opening batch.`);
  process.exit(1);
}
console.log(priceSafe ? "\nEverything matches. The Safe can sign the opening batch." : "\nThe contracts match, but wait for the price before opening.");
process.exit(priceSafe ? 0 : 2);
