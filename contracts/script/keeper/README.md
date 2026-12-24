# InkVault keeper

Records an oracle price every minute and liquidates positions that are over the threshold. It finds borrowers
from the vault's `Borrowed` events. Each liquidation pays the keeper's wallet the caller reward (5% of the debt).

It must run continuously from deployment. If nobody records a price for more than 10 minutes, borrowing and
liquidations stop until there are 30 new minutes of prices without a gap. Run it under a supervisor that restarts it
(systemd with `Restart=always`), and ideally run a second, poke-only copy on another machine with another key: leave
out `VAULT_ADDRESS`.

```bash
cd contracts/script/keeper && npm install
```

```bash
ORACLE_ADDRESS=0x... VAULT_ADDRESS=0x... START_BLOCK=... npm start
```

| Env | Meaning |
| --- | --- |
| `INK_RPC_URL` | RPC endpoints, comma-separated; each request goes to the first that answers. Defaults to two public Ink RPCs |
| `KEEPER_PRIVATE_KEY` | Pays gas and receives rewards. Never logged. Use a dedicated hot key with a little ETH. |
| `ORACLE_ADDRESS` | The oracle. For several markets, separate them with commas |
| `VAULT_ADDRESS` | The collateral vault of each oracle, in the same order; without it the keeper only pokes |
| `START_BLOCK` | Block each vault was deployed in, in the same order; required with `VAULT_ADDRESS` |
| `STATE_FILE` | Where scan progress is saved, default `keeper-state.json`. Safe to delete: it scans again. |
| `CHECK_INTERVAL_SEC` | Seconds between checks, default 30 |
| `POKE_INTERVAL_SEC` | Oracle observation age that triggers a poke, default 60 (the contract minimum) |
| `MAX_FEE_GWEI` | Highest gas price it will ever sign, default 1. Ink normally costs under 0.01 |
| `HEARTBEAT_URL` | Optional. Requested after every round without errors. Point it at a monitor (for example healthchecks.io) that alerts you when the requests stop, which also covers a low balance |
| `DRY_RUN=1` | Read only, no key needed |

`--once` runs a single round and exits with code 1 if any step failed. Watch the log for `ERROR`. A balance under
0.003 ETH is an error too: that is about five days of gas.

Run one process for all markets. Two processes with the same key would compete for its nonces.

A transaction that is not mined within 30 seconds is replaced with a higher fee. Loans under 0.0001 ETH are skipped,
because the reward does not cover the gas.

`npm test` runs the keeper against a fake RPC that fails in different ways. It needs neither network nor Foundry.

`npm run test:fork` runs the keeper against a local anvil fork: it opens a position, crashes the real pool and
checks that the keeper liquidates it. Needs Foundry; sends nothing to Ink.
