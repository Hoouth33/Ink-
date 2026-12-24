# Chimera contracts on Ink: findings

Read on-chain on 2026-12-19 (block ~64222598). Source: verified code on explorer.inkonchain.com.

## WIRED

| Item | Value |
| --- | --- |
| ERC20 token | `0xC7d264d906B488ef6660005af5450c979F58006c` (TransparentUpgradeableProxy → `ChimeraToken404` at `0xE2F8…8806`) |
| ERC721 collection | `0x7c701C0148E0e965065AA05E008AC9341E6eFC6c` (TransparentUpgradeableProxy → `ChimeraCollectionOwnership404` at `0x0e0f…be69`) |
| Proxy admins | `0xe9f7…4863` (token), `0xbe14…fa3d` (collection), both owned by `0x44C6…453C` (a contract, likely a multisig) |
| Collection owner | `0x7171E64E979265aeD6588577D1c6b60A701d7866` (EOA with EIP-7702 delegation; same address owns QUOTRONS) |
| NFT transfer validator | `0xA000027A9B2802E1ddf7000061001e5c005A0000` (Limit Break StrictAuthorizedTransferSecurityRegistry) |
| Token supply | 182 WIRED fungible; 817 activated NFTs; cap 999 |
| Pool | Uniswap v4 `0x63a8…4bce`, WETH/WIRED, fee 0, tick spacing 60, hook `ChimeraHook404` `0x2Eeb…2DCC` |
| PoolManager | `0x360E68faCcca8cA495c1B759Fd9EEe466db9FB32` |
| Hook fee | 300 bps on the WETH side. The pool creator `0xA9b425E86652Fef1300bf6767F8291Cd3b11d39B` (an address without code) can set it between 1% and 10% at any time with `updateFees` |

How the 404 works (ChimeraToken404):

- Holding ≥ 1e18 auto-mints "dark" NFTs, one per whole token, unless `skipNFT[holder]`.
- `setSkipNFT(bool)` is callable by anyone for themselves (not the PoolManager).
- Transferring a dark NFT moves 1e18 of the ERC20 (`moveBacking`), through the transfer validator.
- `activate(id)` burns 1e18 and makes the NFT permanent and earning (WETH rewards). `redeem(id)` reverses it.
- No pause, no blocklist, no confiscation in the current implementation. But both proxies are upgradeable, so the admin can change any of this.

Risks to track:

1. Upgrade risk: the proxy admin owner can replace the token logic at any time.
2. The token holds no restriction on transfers today; an upgrade could add one and trap collateral.
3. The pool creator controls the hook fee. The oracle counts at most 3% for liquidations and the live fee for loans.
4. A transfer that would mint or burn more than 64 NFTs for one address reverts (`SYNC_LIMIT`). Withdraw large amounts in parts.
5. Transfers that mint an NFT use gas that varies between blocks; wallets need a margin over the estimate.
6. Reveal draws: an NFT that dissolves and re-mints gets new random artwork.

## QUOTRONS (not in the MVP)

| Item | Value |
| --- | --- |
| Token | `0xfe858a0Dd13DB45Cc11E89902B44e139865e2012` (`QuotronInkToken`, not a proxy) |
| Owner | `0x7171E64E979265aeD6588577D1c6b60A701d7866` (single key) |
| Pool | Calamari (v4-style) `0x2edb…4a5a`, native ETH, PoolManager `0x6E47…9560` |
| Supply | MAX_ID 4444, 3523 hardwired, 921 fungible |
| `venueEnforcement` | true (likely blocks transfers to unapproved contracts) |
| `paused` / `pauseRenounced` | false / false (owner can still pause transfers) |

Checked on a fork on 2026-12-23: contracts can hold and return QUOTRON without permission. The venue list is a fixed blocklist, and only the canonical pool (`0x2edb…4a5a`) can settle trades. See "QUOTRON" in DESIGN.md for the trust that remains.
