// Runs the real keeper against a local anvil fork of Ink: deploys the protocol, opens a position, crashes
// the real WIRED/WETH pool and checks that the keeper finds and liquidates the position on its own.
// Local only: it uses anvil's public test keys and never sends anything to Ink. Needs foundry.
//   npm run test:fork

import { execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { Contract, ContractFactory, JsonRpcProvider, Wallet, getAddress, parseEther, toQuantity } from "ethers";

const FORK_BLOCK = 64222598;
const PORT = 8599;
const RPC = `http://127.0.0.1:${PORT}`;
const UPSTREAM = process.env.INK_RPC_URL ?? "https://rpc-gel.inkonchain.com";
const DEPLOYER_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"; // anvil #0
const KEEPER_KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d"; // anvil #1
const WIRED = "0xC7d264d906B488ef6660005af5450c979F58006c";
const SAFE = getAddress("0x" + "5afe".repeat(10));
const POOL_MANAGER = "0x360E68faCcca8cA495c1B759Fd9EEe466db9FB32";
const HOLDER = "0x0cC7CEdb0935ceaB0B4A6B38eE7dcfd403b19A7b";

const contracts = fileURLToPath(new URL("../..", import.meta.url));
const work = mkdtempSync(join(tmpdir(), "inkvault-keeper-"));
const children = [];
let keeperLog = "";

function check(ok, what) {
  if (!ok) throw new Error(`FAILED: ${what}`);
  console.log(`ok: ${what}`);
}

async function main() {
  children.push(
    spawn("anvil", ["--fork-url", UPSTREAM, "--fork-block-number", String(FORK_BLOCK), "--port", String(PORT), "--silent"]),
  );
  const provider = new JsonRpcProvider(RPC, undefined, { cacheTimeout: -1 });
  for (let i = 0; ; i++) {
    try {
      await provider.send("eth_chainId", []);
      break;
    } catch (err) {
      if (i > 60) throw err;
      await sleep(250);
    }
  }

  // Deploy with the real script, to a stand-in Safe.
  // Broadcast records go to a temp folder so they never look like a mainnet deployment.
  execFileSync("forge", ["build"], { cwd: contracts, stdio: "pipe" });
  const mockSafe = JSON.parse(readFileSync(join(contracts, "out/Mocks.sol/MockSafe.json"), "utf8"));
  await provider.send("anvil_setCode", [SAFE, mockSafe.deployedBytecode.object]);
  execFileSync(
    "forge",
    ["script", "script/DeployAll.s.sol", "--rpc-url", RPC, "--broadcast", "--private-key", DEPLOYER_KEY],
    { cwd: contracts, env: { ...process.env, SAFE, PUBLIC_BORROWING: "true", FOUNDRY_BROADCAST: work }, stdio: "pipe" },
  );
  const record = join(work, "DeployAll.s.sol/57073/run-latest.json");
  execFileSync(process.execPath, ["script/launch-files.mjs", record], { cwd: contracts, env: { ...process.env, OUT_DIR: work }, stdio: "pipe" });
  const batches = ["safe-1-accept.json", "safe-2-open.json"].map((f) => JSON.parse(readFileSync(join(work, f), "utf8")));
  const settings = Object.fromEntries(
    ["keeper.env", "app.env"].flatMap((f) => readFileSync(join(work, f), "utf8").trim().split("\n").map((l) => l.split("="))),
  );
  const [poolAddr, vaultAddr, oracleAddr] = [settings.VITE_POOL, settings.VAULT_ADDRESS, settings.ORACLE_ADDRESS];

  const deployer = new Wallet(DEPLOYER_KEY, provider);
  const as = async (who) => {
    await provider.send("anvil_setBalance", [who, toQuantity(parseEther("100"))]);
    await provider.send("anvil_impersonateAccount", [who]);
    return provider.getSigner(who);
  };
  const done = async (tx) => (await tx).wait();
  const minute = async () => {
    await provider.send("evm_increaseTime", [60]);
    await provider.send("evm_mine", []);
  };

  // The script leaves everything closed. Run both batches as the Safe, with the check in between.
  const safe = await as(SAFE);
  const runBatch = async ({ transactions }) => {
    for (const { to, contractMethod: m, contractInputsValues: v } of transactions) {
      const contract = new Contract(to, [{ type: "function", stateMutability: "nonpayable", outputs: [], ...m }], safe);
      await done(contract[m.name](...m.inputs.map((i) => (i.type === "bool" ? v[i.name] === "true" : v[i.name]))));
    }
  };
  const launchCheck = () => {
    const script = fileURLToPath(new URL("launch-check.mjs", import.meta.url));
    const run = spawnSync(process.execPath, [script, join(work, "check.json")], { env: { ...process.env, INK_RPC_URL: RPC } });
    return { status: run.status, out: `${run.stdout}${run.stderr}` };
  };
  check(launchCheck().status === 1, "the launch check refuses before the Safe owns the contracts");
  await runBatch(batches[0]);
  const fresh = launchCheck();
  check(fresh.status === 2, `after the first batch everything matches and it only waits for prices\n${fresh.status === 2 ? "" : fresh.out}`);
  const snapshot = await provider.send("evm_snapshot", []);
  await done(deployer.sendTransaction({ to: deployer.address, value: 0 }));
  check(/WRONG the deploy wallet/.test(launchCheck().out), "it notices a deploy key that was used again");
  await provider.send("evm_revert", [snapshot]);
  await runBatch(batches[1]);
  const view = ["function borrowPaused() view returns (bool)", "function collateralPaused() view returns (bool)"];
  const opened = new Contract(vaultAddr, view, provider);
  check(!(await opened.borrowPaused()) && !(await opened.collateralPaused()), "the second batch opens the vault");

  const oracle = new Contract(oracleAddr, ["function poke()"], deployer);
  const pool = new Contract(poolAddr, ["function deposit() payable", "function debtOf(address) view returns (uint256)"], deployer);
  const holder = await as(HOLDER);
  const erc20 = ["function approve(address,uint256)", "function transfer(address,uint256)"];
  const vault = new Contract(
    vaultAddr,
    ["function depositCollateral(uint256)", "function borrow(uint256)", "function isLiquidatable(address) view returns (bool)"],
    holder,
  );

  for (let i = 0; i < 31; i++) {
    await minute();
    await done(oracle.poke());
  }
  await done(pool.deposit({ value: parseEther("2") }));
  await done(new Contract(WIRED, erc20, holder).approve(vaultAddr, parseEther("1")));
  await done(vault.depositCollateral(parseEther("0.87")));
  await done(vault.borrow(parseEther("0.7")));
  check((await pool.debtOf(HOLDER)) > 0n, "position opened");

  // Crash the real pool: sell 7 WIRED taken from the PoolManager's own balance.
  const artifact = JSON.parse(readFileSync(join(contracts, "out/RiskForkBase.sol/PoolTrader.json"), "utf8"));
  const trader = await new ContractFactory(artifact.abi, artifact.bytecode.object, deployer).deploy();
  await trader.waitForDeployment();
  await done(new Contract(WIRED, erc20, await as(POOL_MANAGER)).transfer(await trader.getAddress(), parseEther("7")));
  await done(trader.sellWired(parseEther("7")));
  check(!(await vault.isLiquidatable(HOLDER)), "not liquidatable right after the crash");

  // Only the keeper pokes and liquidates from here on; this script just moves the clock.
  // START_BLOCK is before the fork, so the borrower scan also needs several real 1000-block chunks.
  const keeper = spawn(process.execPath, [fileURLToPath(new URL("keeper.mjs", import.meta.url))], {
    env: {
      PATH: process.env.PATH,
      INK_RPC_URL: RPC,
      KEEPER_PRIVATE_KEY: KEEPER_KEY,
      ORACLE_ADDRESS: oracleAddr,
      VAULT_ADDRESS: vaultAddr,
      START_BLOCK: String(FORK_BLOCK - 2500),
      STATE_FILE: join(work, "state.json"),
      CHECK_INTERVAL_SEC: "0.3",
    },
  });
  children.push(keeper);
  for (const stream of [keeper.stdout, keeper.stderr]) stream.on("data", (d) => (keeperLog += d));

  let minutes = 0;
  while ((await pool.debtOf(HOLDER)) > 0n && minutes < 60) {
    await minute();
    minutes++;
    await sleep(900);
  }
  check((await pool.debtOf(HOLDER)) === 0n, `keeper liquidated the position (${minutes} simulated minutes after the crash)`);
  await sleep(500);
  check(/liquidation of 0x\w+ mined/.test(keeperLog), "the liquidation was the keeper's own transaction");
  check(!keeperLog.includes(KEEPER_KEY.slice(2)), "the key never appears in the logs");
  check(JSON.parse(readFileSync(join(work, "state.json"), "utf8")).markets[getAddress(vaultAddr)].borrowers.includes(HOLDER), "progress saved");
}

try {
  await main();
} catch (err) {
  console.error(err.stderr?.toString() || err.message);
  process.exitCode = 1;
} finally {
  if (process.exitCode || process.env.VERBOSE) console.log(keeperLog.slice(-6000));
  for (const c of children) c.kill();
  rmSync(work, { recursive: true, force: true });
}
process.exit();
