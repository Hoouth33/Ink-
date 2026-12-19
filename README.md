# Inkwell

Borrow ETH against WIRED on Ink. MVP: pool lending, WIRED only, capped, whitelisted.

- `contracts/` Foundry project. Interfaces in `src/interfaces/` are frozen.
- `app/` frontend (Session C).
- `docs/DESIGN.md` design, flows, parameters. `docs/CHIMERA_NOTES.md` on-chain findings.

```bash
cd contracts && forge test
```

Fork tests use `INK_RPC_URL` (defaults to the public Ink RPC) and pin block 64222598.
