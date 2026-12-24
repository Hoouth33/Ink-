// After `forge script script/DeployAll.s.sol --broadcast`, writes the files needed to open the protocol:
//   launch/safe-1-accept.json  first batch for the Safe's Transaction Builder: take ownership from the deploy key
//   launch/check.json          what script/keeper/launch-check.mjs compares with the chain, between the two batches
//   launch/safe-2-open.json    second batch: set the limits and open
//   launch/keeper.env       keeper settings, without the private key
//   launch/app.env          app build settings
// Usage: node script/launch-files.mjs [broadcast file]
// For QUOTRON, give the DeployQuotron.s.sol file. Its files go to launch-quotron/.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const source = process.argv[2] ?? `${root}broadcast/DeployAll.s.sol/57073/run-latest.json`;
const DEPOSIT_CAP = "2000000000000000000"; // 2 ETH
const DEBT_CAP = "700000000000000000"; // 0.7 ETH in total, see "Holding the price down" in docs/DESIGN.md

const run = JSON.parse(readFileSync(source, "utf8"));
if (Number(run.chain) !== 57073) throw new Error(`${source} is not an Ink mainnet deployment`);

const receipts = new Map(run.receipts.map((r) => [r.transactionHash, r]));
const pendingTx = run.transactions.filter((t) => Number(receipts.get(t.hash)?.status) !== 1);
if (pendingTx.length > 0) throw new Error(`${pendingTx.length} transactions are missing or failed: the deployment is incomplete`);

const created = run.transactions.filter((t) => t.transactionType === "CREATE");
const only = (list, what) => {
  if (list.length !== 1) throw new Error(`expected one ${what}, found ${list.length}`);
  return list[0];
};
const named = (name) => only(created.filter((t) => t.contractName === name), name);
// A proxy is told apart by the implementation it was created with.
const proxyOf = (name) => {
  const impl = named(name).contractAddress.toLowerCase();
  return only(
    created.filter((t) => t.contractName === "ERC1967Proxy" && t.arguments?.[0]?.toLowerCase() === impl),
    `${name} proxy`,
  );
};
const quotron = created.some((t) => t.contractName === "QuotronOracle");
const prefix = quotron ? "Quotron" : "InkVault";
const out = process.env.OUT_DIR ?? `${root}${quotron ? "launch-quotron" : "launch"}`;
const pool = proxyOf("InkVaultPool");
const vault = proxyOf(`${prefix}Collateral`);
const oracle = named(`${prefix}Oracle`);
const liquidator = named(`${prefix}Liquidator`);
const startBlock = Number(receipts.get(vault.hash).blockNumber);

const call = (to, name, type, value) => ({
  to,
  value: "0",
  data: null,
  contractMethod: { name, payable: false, inputs: type ? [{ name: "value", type, internalType: type }] : [] },
  contractInputsValues: type ? { value } : {},
});
const batch = (name, description, transactions) => ({
  version: "1.0",
  chainId: "57073",
  createdAt: Date.now(),
  meta: { name: `InkVault${quotron ? " QUOTRON" : ""}: ${name}`, description },
  transactions,
});
// Two batches on purpose. Until the first one the deploy key could still change the contracts, so nothing may open
// before somebody has checked them under the Safe's control.
const accept = batch(
  "1. take ownership",
  "Accept ownership of the four contracts. Nothing opens yet. Run launch-check.mjs before signing the next one.",
  [pool, vault, oracle, liquidator].map((c) => call(c.contractAddress, "acceptOwnership")),
);
const restricted = run.transactions.some((t) => t.function?.startsWith("setWhitelisted("));
const open = batch("2. open", "Set the launch limits and open deposits and borrowing. Only after launch-check.mjs passes.", [
  call(vault.contractAddress, "setGlobalDebtCap", "uint256", DEBT_CAP),
  ...(restricted ? [] : [call(vault.contractAddress, "setWhitelistEnabled", "bool", "false")]),
  call(pool.contractAddress, "setDepositCap", "uint256", DEPOSIT_CAP),
  call(vault.contractAddress, "setCollateralPaused", "bool", "false"),
  call(vault.contractAddress, "setBorrowPaused", "bool", "false"),
]);
const deployer = run.transactions[0].transaction.from;
const handover = run.transactions.find((t) => t.function?.startsWith("transferOwnership("));
const check = {
  deployer,
  nextNonce: Math.max(...run.transactions.map((t) => Number(t.transaction.nonce))) + 1,
  safe: handover.arguments[0],
  token: quotron ? "0xfe858a0Dd13DB45Cc11E89902B44e139865e2012" : "0xC7d264d906B488ef6660005af5450c979F58006c",
  restricted,
  debtCap: DEBT_CAP,
  addresses: {
    pool: pool.contractAddress,
    vault: vault.contractAddress,
    oracle: oracle.contractAddress,
    liquidator: liquidator.contractAddress,
    poolImpl: named("InkVaultPool").contractAddress,
    vaultImpl: named(`${prefix}Collateral`).contractAddress,
  },
};

mkdirSync(out, { recursive: true });
const save = (name, data) => writeFileSync(`${out}/${name}`, JSON.stringify(data, null, 2) + "\n");
save("safe-1-accept.json", accept);
save("check.json", check);
save("safe-2-open.json", open);
// The keeper serves every market in one process, so the second market is added to the settings of the first.
const first = process.env.FIRST_KEEPER_ENV ?? `${root}launch/keeper.env`;
const before = quotron && existsSync(first) ? Object.fromEntries(readFileSync(first, "utf8").trim().split("\n").map((l) => l.split("="))) : {};
if (quotron && !before.VAULT_ADDRESS) console.warn(`No WIRED settings in ${first}: keeper.env will only have QUOTRON`);
const keeperEnv = { ORACLE_ADDRESS: oracle.contractAddress, VAULT_ADDRESS: vault.contractAddress, START_BLOCK: startBlock };
writeFileSync(
  `${out}/keeper.env`,
  Object.entries(keeperEnv).map(([k, v]) => `${k}=${before[k] ? `${before[k]},` : ""}${v}\n`).join(""),
);
// The site is built with all markets at once, so the first one's addresses go along.
const firstApp = process.env.FIRST_APP_ENV ?? `${root}launch/app.env`;
const others = quotron && existsSync(firstApp) ? readFileSync(firstApp, "utf8") : "";
if (quotron && !others) console.warn(`No WIRED addresses in ${firstApp}: add them to app.env before building the site`);
writeFileSync(
  `${out}/app.env`,
  others +
    [["POOL", pool], ["VAULT", vault], ["ORACLE", oracle]]
      .map(([name, c]) => `VITE_${quotron ? "QUOTRON_" : ""}${name}=${c.contractAddress}\n`)
      .join(""),
);
console.log(`pool       ${pool.contractAddress}\nvault      ${vault.contractAddress}\noracle     ${oracle.contractAddress}`);
console.log(`liquidator ${liquidator.contractAddress}\nblock      ${startBlock}\nFiles written to ${out}`);
