# InkVault contracts

Foundry project. The design, parameters and trade-offs are in [`docs/DESIGN.md`](../docs/DESIGN.md).

```bash
git submodule update --init --recursive
forge test          # unit, fuzz, invariant and fork tests; the fork tests read Ink at a pinned block
forge fmt --check
```

- `src/` the four contracts and their interfaces.
- `script/DeployAll.s.sol` the only deploy script. It leaves everything closed until the Safe opens it.
- `script/launch-files.mjs` writes the Safe batch, keeper settings and app settings from a finished deployment.
- `script/keeper/` the bot.
