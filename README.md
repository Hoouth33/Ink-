# Inkpawn

The product is called Inkpawn. The contracts were deployed under an earlier name, so the code and the contracts say `InkVault`.

Borrow ETH against WIRED on Ink. MVP: pool lending, WIRED only, capped, open to all borrowers.

- `contracts/` Foundry project.
- `contracts/script/keeper/` bot that keeps the oracle fresh and liquidates.
- `app/` frontend.
- `docs/DESIGN.md` design, flows, parameters. `docs/CHIMERA_NOTES.md` on-chain findings.

```bash
cd contracts && forge test
```

Fork tests use `INK_RPC_URL` (defaults to the public Ink RPC) and pin block 64222598.

## Live contracts (Ink mainnet)

| WIRED market | Address |
| --- | --- |
| Pool | `0xbfFFDA3f40784c55E148d970d1bc3E00F95Adc2D` |
| Collateral vault | `0x40293162cbFa2903424f72B7592039338b897114` |
| Oracle | `0x2E0eB27AafC9896fa968a21b616fC8d421317734` |
| Liquidator | `0xbF970d2CC5276571F79cB6A3c8366D7ef16174bb` |
| Owner (Safe, 3 of 3) | `0xc09cC45EdF3Cb96f187bBCE38ca3BF0fED3c6D14` |

Deployed on 2026-12-24 from commit `86bd93e`, block 64644924.

## Deploy to Ink mainnet

The steps are for WIRED. QUOTRON is a second deployment with `script/DeployQuotron.s.sol`, then `node script/launch-files.mjs broadcast/DeployQuotron.s.sol/57073/run-latest.json`. Its files already include the WIRED settings.

1. Create the partners' Safe on Ink and fund a deploy wallet with a little ETH for gas.
2. Simulate first (no `--broadcast`), then broadcast with a hardware wallet or keystore:

```bash
cd contracts && SAFE=0xYourSafe PUBLIC_BORROWING=true forge script script/DeployAll.s.sol --rpc-url ink --ledger --broadcast
```

3. Start the keeper (`contracts/script/keeper/`) and leave it running: it records an oracle price every minute and liquidates unsafe positions. Borrowing needs 30 minutes of observations without a gap.
4. `node script/launch-files.mjs` (in `contracts/`) writes two batches for the Safe, the keeper settings and the app settings. The Safe signs `safe-1-accept.json`, then `script/keeper/launch-check.mjs` compares the contracts with what was deployed, and only then the Safe signs `safe-2-open.json`. The deploy key could change anything before the first batch, so do not skip the check. Follow [docs/RUNBOOK.md](docs/RUNBOOK.md).
5. Build the app with the printed addresses (`VITE_POOL`, `VITE_VAULT`, `VITE_ORACLE`) and host `app/dist/`. See `app/README.md`.

`contracts/test/fork/EndToEnd.t.sol` runs this same deploy script against the real WIRED pool and checks the full cycle: lend, borrow, repay, withdraw, pause, crash and liquidation.
`contracts/test/fork/LiquidationAttack.t.sol` checks that price manipulation cannot liquidate healthy borrowers.

The contracts have not been externally audited.
