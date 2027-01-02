# Inkpawn

The product is called Inkpawn. The contracts were deployed under an earlier name, so the code and the contracts say `InkVault`.

Borrow ETH against WIRED or QUOTRON on Ink, funded by ETH lenders. Each market is a separate, capped pool, open to all borrowers.

PAWN (`0xf5a34B640d5Ec57B96bf947Fd638899A1256e798`) is Inkpawn's own token and sits at the centre of the protocol: staking it shares protocol fee revenue paid in ETH and cuts loan interest by up to 15%. Staking is live since 2026-12-28 in the vault `0x45fa4BF960724f06D9b9A08C6494c204b26b4C54`; see `docs/STAKING.md`. Official X: [@INKpawnFi](https://x.com/INKpawnFi).

- `contracts/` Foundry project.
- `contracts/script/keeper/` bot that keeps the oracle fresh and liquidates.
- `app/` frontend: markets, dashboard, protocol metrics, PAWN token and staking pages, and docs. Hero and metrics numbers are read from the pool contracts; the staking page reads the live staking vault configured by `VITE_PAWN_STAKING`.
- `docs/DESIGN.md` design, flows, parameters. `docs/CHIMERA_NOTES.md` on-chain findings.
- `docs/STAKING.md` PAWN staking and the interest discount rebate. The staking vault
  `0x45fa4BF960724f06D9b9A08C6494c204b26b4C54` is live on Ink mainnet since 2026-12-28.
- `docs/TIMELOCK.md` the 48 hour timelock and emergency guardian design for the lending contracts.
- `docs/PAWN_DRIP.md` PAWN drip incentives for lenders and borrowers with linear vesting and a
  staking multiplier. Designed and implemented, not deployed; the budget, vesting and
  multiplier decisions are still open there.

```bash
cd contracts && forge test
```

Fork tests use `INK_RPC_URL` (defaults to the public Ink RPC) and pin block 64222598.

## Live contracts (Ink mainnet)

| | WIRED market | QUOTRON market |
| --- | --- | --- |
| Pool | `0xbfFFDA3f40784c55E148d970d1bc3E00F95Adc2D` | `0x1190a15856BDb5F3FE0150958C71910503c8fC0F` |
| Collateral vault | `0x40293162cbFa2903424f72B7592039338b897114` | `0x5320b8aC70Ff9e00Fe68986b1F56C8282715Af71` |
| Oracle | `0x2E0eB27AafC9896fa968a21b616fC8d421317734` | `0x3C73675e2C5Cbe9681B71699302Fd1865fea191d` |
| Liquidator | `0xbF970d2CC5276571F79cB6A3c8366D7ef16174bb` | `0x0e4Ed76c7fFAe80916609b0a35E61F7FE26fFacE` |

The Safe `0xc09cC45EdF3Cb96f187bBCE38ca3BF0fED3c6D14` (3 of 3) owns all of them, and the PAWN
staking vault `0x45fa4BF960724f06D9b9A08C6494c204b26b4C54`. Moving the lending contracts behind a
48 hour timelock, with a pause-only guardian, is designed in `docs/TIMELOCK.md`.

WIRED was deployed on 2026-12-24 from commit `86bd93e` in block 64644924, QUOTRON on 2026-12-25 from the same contracts in block 64665565.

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
