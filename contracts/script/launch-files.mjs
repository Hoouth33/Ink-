// After `forge script script/DeployAll.s.sol --broadcast`, writes the files needed to open the protocol:
//   launch/safe-open.json   batch for the Safe's Transaction Builder: accept ownership, then open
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
const batch = {
  version: "1.0",
  chainId: "57073",
  createdAt: Date.now(),
  meta: { name: `Open InkVault${quotron ? " for QUOTRON" : ""}`, description: "Accept ownership of the four contracts, then open deposits and borrowing." },
  transactions: [
    ...[pool, vault, oracle, liquidator].map((c) => call(c.contractAddress, "acceptOwnership")),
    call(vault.contractAddress, "setGlobalDebtCap", "uint256", DEBT_CAP),
    call(pool.contractAddress, "setDepositCap", "uint256", DEPOSIT_CAP),
    call(vault.contractAddress, "setCollateralPaused", "bool", "false"),
    call(vault.contractAddress, "setBorrowPaused", "bool", "false"),
  ],
};

mkdirSync(out, { recursive: true });
writeFileSync(`${out}/safe-open.json`, JSON.stringify(batch, null, 2) + "\n");
// The keeper serves every market in one process, so the second market is added to the settings of the first.
const first = process.env.FIRST_KEEPER_ENV ?? `${root}launch/keeper.env`;
const before = quotron && existsSync(first) ? Object.fromEntries(readFileSync(first, "utf8").trim().split("\n").map((l) => l.split("="))) : {};
if (quotron && !before.VAULT_ADDRESS) console.warn(`No WIRED settings in ${first}: keeper.env will only have QUOTRON`);
const keeperEnv = { ORACLE_ADDRESS: oracle.contractAddress, VAULT_ADDRESS: vault.contractAddress, START_BLOCK: startBlock };
writeFileSync(
  `${out}/keeper.env`,
  Object.entries(keeperEnv).map(([k, v]) => `${k}=${before[k] ? `${before[k]},` : ""}${v}\n`).join(""),
);
writeFileSync(
  `${out}/app.env`,
  [["POOL", pool], ["VAULT", vault], ["ORACLE", oracle]]
    .map(([name, c]) => `VITE_${quotron ? "QUOTRON_" : ""}${name}=${c.contractAddress}\n`)
    .join(""),
);
console.log(`pool       ${pool.contractAddress}\nvault      ${vault.contractAddress}\noracle     ${oracle.contractAddress}`);
console.log(`liquidator ${liquidator.contractAddress}\nblock      ${startBlock}\nFiles written to ${out}`);
