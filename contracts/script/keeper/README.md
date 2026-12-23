# Inkwell keeper

Records an oracle price every minute and liquidates positions that are over the threshold. It finds borrowers
from the vault's `Borrowed` events. Each liquidation pays the keeper's wallet the caller reward (5% of the debt).

It must run continuously from deployment. If it stops for more than 1 hour, borrowing and liquidations stop too
until the oracle gets a new observation.

```bash
cd contracts/script/keeper && npm install
```

```bash
ORACLE_ADDRESS=0x... VAULT_ADDRESS=0x... START_BLOCK=... npm start
```

| Env | Meaning |
| --- | --- |
| `INK_RPC_URL` | RPC endpoint, defaults to the public Ink RPC |
| `KEEPER_PRIVATE_KEY` | Pays gas and receives rewards. Never logged. Use a dedicated hot key with a little ETH. |
| `ORACLE_ADDRESS` | InkwellOracle |
| `VAULT_ADDRESS` | InkwellVault; without it the keeper only pokes |
| `START_BLOCK` | Block the vault was deployed in; required with `VAULT_ADDRESS` |
| `STATE_FILE` | Where scan progress is saved, default `keeper-state.json`. Safe to delete: it scans again. |
| `CHECK_INTERVAL_SEC` | Seconds between checks, default 30 |
| `POKE_INTERVAL_SEC` | Oracle observation age that triggers a poke, default 60 (the contract minimum) |
| `DRY_RUN=1` | Read only, no key needed |

`--once` runs a single round and exits with code 1 if any step failed. Watch the log for `ERROR` and `WARNING`.

`npm run test:fork` runs the keeper against a local anvil fork: it opens a position, crashes the real pool and
checks that the keeper liquidates it. Needs Foundry; sends nothing to Ink.
