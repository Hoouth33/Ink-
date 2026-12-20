# Inkwell keeper

Calls `InkwellOracle.poke()` every few minutes so the TWAP stays covered and fresh, and lists which of a
given set of borrowers are liquidatable. It does not liquidate.

```bash
cd contracts/script/keeper && npm install
```

```bash
ORACLE_ADDRESS=0x... VAULT_ADDRESS=0x... BORROWERS_FILE=borrowers.txt KEEPER_PRIVATE_KEY=0x... npm start
```

| Env | Meaning |
| --- | --- |
| `INK_RPC_URL` | RPC endpoint, defaults to the public Ink RPC |
| `KEEPER_PRIVATE_KEY` | Pays gas for `poke()`. Never logged. Use a dedicated hot key with a little ETH. |
| `ORACLE_ADDRESS` | InkwellOracle |
| `VAULT_ADDRESS` | InkwellVault; without it the keeper only pokes |
| `BORROWERS` / `BORROWERS_FILE` | Comma-separated list and/or a file with one address per line |
| `POKE_INTERVAL_SEC` | Seconds between rounds, default 240 |
| `DRY_RUN=1` | Read only, no key needed |

`--once` runs a single round (useful from cron). The oracle ignores pokes within 60 s of the last one, and the
keeper checks this before sending. The oracle reports `safe = false` if no observation is newer than 1 hour or
the 30-minute window is not covered, so the keeper must run continuously from deployment.
