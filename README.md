# Inkwell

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

1. Create the partners' Safe on Ink and fund a deploy wallet with a little ETH for gas.
2. Simulate first (no `--broadcast`), then broadcast with a hardware wallet or keystore:

```bash
cd contracts && SAFE=0xYourSafe PUBLIC_BORROWING=true forge script script/DeployAll.s.sol --rpc-url ink --ledger --broadcast
```

3. From the Safe, call `acceptOwnership()` on the pool, vault, oracle and liquidator.
4. Start the keeper (`contracts/script/keeper/`) and leave it running: it records an oracle price every minute and liquidates unsafe positions. Borrowing opens once 30 minutes of observations exist.
5. Build the app with the printed addresses (`VITE_POOL`, `VITE_VAULT`, `VITE_ORACLE`) and host `app/dist/`. See `app/README.md`.

`contracts/test/fork/EndToEnd.t.sol` runs this same deploy script against the real WIRED pool and checks the full cycle: lend, borrow, repay, withdraw, pause, crash and liquidation.
`contracts/test/fork/LiquidationAttack.t.sol` checks that price manipulation cannot liquidate healthy borrowers.

The contracts have not been externally audited.
