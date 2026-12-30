# InkVault keeper

Records an oracle price every minute and liquidates positions that are over the threshold. It finds borrowers
from the vault's `Borrowed` events. Each liquidation pays the keeper's wallet the caller reward (5% of the debt).

With `NFT_VAULT_ADDRESS` set it also watches the literal-NFT vaults in the same process: WIRED and SIPHON
positions are liquidated by conversion (redeem/surface, then sell, with the same 2% slippage floor on the
quote), and a liquidatable QUOTRON position gets its Dutch auction started, and restarted if it expires
unsold after 3 days. A live auction is left alone. The auction starter earns the reward if the position
sells. The NFT vaults price off the fungible markets' oracles, so each one's oracle must be in
`ORACLE_ADDRESS`; the keeper checks that every round and refuses to liquidate a vault it does not poke for.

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
| `NFT_VAULT_ADDRESS` | Optional. The literal-NFT vaults, comma-separated; without it the keeper only serves the fungible markets |
| `NFT_START_BLOCK` | Block each NFT vault was deployed in, in the same order; required with `NFT_VAULT_ADDRESS` |
| `STATE_FILE` | Where scan progress is saved, default `keeper-state.json`. Safe to delete: it scans again. |
| `CHECK_INTERVAL_SEC` | Seconds between checks, default 30 |
| `POKE_INTERVAL_SEC` | Oracle observation age that triggers a poke, default 60 (the contract minimum) |
| `MAX_FEE_GWEI` | Highest gas price it will ever sign, default 1. Ink normally costs under 0.01 |
| `HEARTBEAT_URL` | Optional. Requested after every round without errors. Point it at a monitor (for example healthchecks.io) that alerts you when the requests stop, which also covers a low balance |
| `DRY_RUN=1` | Read only, no key needed |

`--once` runs a single round and exits with code 1 if any step failed. Watch the log for `ERROR`. A balance under
0.003 ETH is an error too: that is about five days of gas.

To add the NFT vaults (WIRED, QUOTRON, SIPHON, in that order) to a keeper that is already configured, stop the
running keeper first, then, from the repo root in the same PowerShell session — `KEEPER_PRIVATE_KEY`,
`ORACLE_ADDRESS`, `VAULT_ADDRESS` and `START_BLOCK` stay exactly as they already are in that session:

```powershell
cd contracts\script\keeper
$env:NFT_VAULT_ADDRESS = "0xEf9d491B063649F20575b0e0E3C74fCB7689bc16,0xaA1ac484231C5b97d883125553beBb57EeE8E544,0xF40e32D1A319C578A1d62B7775308c61d1f22aD4"
$env:NFT_START_BLOCK = "65102197,65102197,65102198"
npm start
```

Run one process for all markets. Two processes with the same key would compete for its nonces.

A transaction that is not mined within 30 seconds is replaced with a higher fee. Loans under 0.0001 ETH are skipped,
because the reward does not cover the gas.

`npm test` runs the keeper against a fake RPC that fails in different ways. It needs neither network nor Foundry.

`npm run test:fork` runs the keeper against a local anvil fork: it opens a position, crashes the real pool and
checks that the keeper liquidates it. Needs Foundry; sends nothing to Ink.
