# InkVault

Borrow ETH against WIRED on Ink. MVP: pool lending, WIRED only, capped, open to all borrowers.

- `contracts/` Foundry project.
- `contracts/script/keeper/` bot that keeps the oracle fresh and liquidates.
- `app/` frontend.
- `docs/DESIGN.md` design, flows, parameters. `docs/CHIMERA_NOTES.md` on-chain findings.

```bash
cd contracts && forge test
```

Fork tests use `INK_RPC_URL` (defaults to the public Ink RPC) and pin block 64222598.

## Deploy to Ink mainnet

The steps are for WIRED. QUOTRON is a second deployment with `script/DeployQuotron.s.sol`, then `node script/launch-files.mjs broadcast/DeployQuotron.s.sol/57073/run-latest.json`. Add its keeper settings to the first ones, separated by commas.

1. Create the partners' Safe on Ink and fund a deploy wallet with a little ETH for gas.
2. Simulate first (no `--broadcast`), then broadcast with a hardware wallet or keystore:

```bash
cd contracts && SAFE=0xYourSafe PUBLIC_BORROWING=true forge script script/DeployAll.s.sol --rpc-url ink --ledger --broadcast
```

3. Start the keeper (`contracts/script/keeper/`) and leave it running: it records an oracle price every minute and liquidates unsafe positions. Borrowing needs 30 minutes of observations without a gap.
4. Deposits and borrowing are closed after the deploy. `node script/launch-files.mjs` (in `contracts/`) writes `launch/safe-open.json`: load it in the Safe's Transaction Builder. It accepts ownership of the four contracts, sets the launch limits (2 ETH of deposits, 0.7 ETH of debt in total) and unpauses collateral and borrowing in one batch. It also writes the settings for the keeper and the app.
5. Build the app with the printed addresses (`VITE_POOL`, `VITE_VAULT`, `VITE_ORACLE`) and host `app/dist/`. See `app/README.md`.

`contracts/test/fork/EndToEnd.t.sol` runs this same deploy script against the real WIRED pool and checks the full cycle: lend, borrow, repay, withdraw, pause, crash and liquidation.
`contracts/test/fork/LiquidationAttack.t.sol` checks that price manipulation cannot liquidate healthy borrowers.

The contracts have not been externally audited.
