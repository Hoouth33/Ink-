# NFT collateral loans

Borrowing ETH against a literal NFT, for three collections: activated WIRED NFTs, hardwired
QUOTRON NFTs, and SIPHON creatures. This document records the on-chain behaviour verified on
2026-12-30, the design built on it, the launch parameters, the risks, and the checklist for
opening the markets. Nothing here is deployed yet; `script/DeployNftLoans.s.sol` is a proposal
for Safe review and everything it deploys is born closed.

## How each NFT actually behaves

### WIRED (collection `0x7c701C0148E0e965065AA05E008AC9341E6eFC6c`, token `0xC7d264d906B488ef6660005af5450c979F58006c`)

- `permanent(id)` on the collection distinguishes activated NFTs from dark (fungible-backed)
  ones. Only activated NFTs are collateral.
- Transferring an activated NFT moves no ERC20. The Limit Break transfer validator blocks
  approve-and-pull: the caller of a transfer must be the current owner, so deposits are
  pushes (`safeTransferFrom` from the borrower) and returns are pushes from the vault.
- `token.redeem(id)`, called by the NFT's owner, burns the NFT and credits exactly 1 WIRED,
  with no fee and no waiting period — unless the NFT is staked for rewards, in which case
  transfers revert (`StakeActive`). Most activated NFTs are staked until 2027-03-26, so the
  immediately addressable set is small.
- The vault calls `token.setSkipNFT(true)` on itself at initialize. That keeps redeem clean
  (no dark NFT minted back) and makes dark NFTs unpushable into the vault.
- Pending rewards follow the NFT. While it sits in the vault they keep accruing to it;
  withdrawing returns them with the NFT, unclaimed. At liquidation the vault claims them
  (`collection.claimRewards(id)`, then `claimCredit()` on the rewards ledger
  `0xB1Af7b828F3E00a4C5855720Ec60e643f6E36540`) and they add to the proceeds.
- Both contracts are upgradeable proxies controlled by a third-party multisig, and the
  collection owner can change the transfer validator.

### QUOTRON (collection `0x69b56842c64bBEAa58A7B7659761059E34147Be1`, token `0xfe858a0Dd13DB45Cc11E89902B44e139865e2012`)

- `token.isHardwired(id)` distinguishes hardwired NFTs. Only those are collateral.
- Push deposits and push returns of the same tokenId work; pull is blocked by the same
  validator; no ERC20 moves with the NFT.
- There is no unwrap or redeem. Hardwiring is irreversible, so a liquidation cannot convert
  the NFT — it can only sell it. The vault runs its own Dutch auction; the vault pushing the
  NFTs to the buyer works without any permission, while a buyer pulling them would revert.
- A recent hardwired sale cleared at 1.9 WETH against a fungible value of about 2.27 ETH.
  The market is thin and the NFT price is not guaranteed to track 1 fungible token.
- The collection is UUPS-upgradeable with a single owner, who can also pause transfers.
  A pause freezes deposits, returns and auction settlement alike.

### SIPHON creatures (collection `0x14ecc39161A4AC8B33c32952E37629CeE2B8eE19`, token `0xECFEF29306BFC7b8d4cE714A289a54f251e06338`)

- A plain ERC721 (supply 4535, not a proxy). Its OpenSea validator does not currently block
  the vault, but the owner (an EOA) can change the validator.
- Push deposits and push returns of the same tokenId work.
- Liquidation converts: the vault, as owner, calls
  `collection.surface(ids, 0.95e18 * ids.length, vault, "")` and receives exactly
  0.95 SIPHON per creature, then sells on the existing two-hop route.
- The reference value is therefore 0.95 × the fungible price.

### Oracles

The existing fungible-market oracles price the reference values: WIRED
`0x2E0eB27AafC9896fa968a21b616fC8d421317734`, QUOTRON
`0x3C73675e2C5Cbe9681B71699302Fd1865fea191d`, SIPHON
`0x436b559C09D62E663879d1Fcf526e195261d4A44`. Lending reads `price()` (and requires it to
be safe); liquidation reads `liquidationPrice()` (the TWAP), as in the fungible markets.

## Design

One market per collection, sharing nothing but code:

- A **separate `InkVaultPool` instance** per collection, born with `depositCap = 0`. NFT
  market risk never mixes with the fungible pools or between collections.
- One **`InkNftVault`** per collection: a single contract with a `kind` immutable
  (Wired / Quotron / Siphon) selecting validation and liquidation. UUPS + two-step ownership,
  consistent with the rest of the protocol, born paused, ownership pending to the Safe, the
  Safe set as pause guardian at deploy. An upgrade must report the same kind, collection and
  token, so another market's implementation cannot strand the NFTs. The guardian can only
  pause deposits and borrows; repay, withdrawal and liquidation are never pausable. A
  borrower with debt can still add collateral while deposits are paused.
- Dedicated liquidator instances for the WIRED and SIPHON vaults. The live fungible-market
  liquidators are `onlyVault` for their own vaults and are never reused.

Positions are open-ended, like the fungible markets: one position per borrower per vault,
holding several NFTs, debt tracked in the pool (`debtOf`), interest as in the fungible pools.
A position's value is `count × reference value per NFT`. Borrowing is capped at max LTV;
liquidation triggers when debt exceeds the liquidation LTV of the value at the liquidation
price. Repay any time, directly in the pool. Withdraw any specific NFT whenever the remaining
position is healthy at max LTV, or always when debt is zero; the exact tokenId deposited is
the exact tokenId returned.

### Deposit is a push

The borrower calls `collection.safeTransferFrom(borrower, vault, tokenId)`. The vault's
`onERC721Received` hook is the deposit: it checks the caller is the configured collection,
the sender is neither zero nor the vault, the NFT is of the valid type (WIRED `permanent`,
QUOTRON `isHardwired`, SIPHON collection membership), the per-wallet NFT cap, and the pause
state, then registers the tokenId to the sender. Reverting in the hook reverts the transfer,
so an invalid NFT never lands in the vault.

A plain `transferFrom` skips the hook and registers nothing. Such an NFT is not collateral;
the owner can return it with `rescueUnregistered` (registered collateral can never be
rescued, and the rescue emits an event). The app must always use `safeTransferFrom` and warn
against plain transfers.

### Liquidation

Proceeds always split the same way, with the keeper reward subordinated to the lenders:
lenders are repaid in full before any reward is paid, the reward shrinks to zero before
lenders lose a wei, surplus goes to the borrower, and any remaining debt is written off
(reserves first, then lenders). Payouts fall back to WETH if the recipient rejects ETH, so
nobody can block a liquidation by rejecting payment.

- **WIRED**: claim pending rewards for every NFT in the position, redeem each NFT for
  1 WIRED, sell through the dedicated liquidator. The sale floor is 70% of the position's
  reference value (rewards count toward it).
- **SIPHON**: surface all creatures for 0.95 SIPHON each, sell through the dedicated
  two-hop liquidator. The sale floor is 60% of the reference value.
- **QUOTRON**: a Dutch auction of the whole position. Anyone can start it once the position
  is liquidatable; the price starts at the reference value and decays linearly over 3 days
  to 40% of the start. A buyer pays ETH at or above the current price and receives the exact
  tokenIds atomically. The auction starter earns the liquidation reward. The borrower can
  repay in full at any time before a sale and cancel the auction (`repayAndCancelAuction`,
  or repay in the pool and call `cancelAuction`). An expired auction can be restarted at the
  previous floor, decaying to 40% of that, so restarts walk the price down until the market
  clears. While an auction is live the position is locked against borrows and withdrawals,
  but the borrower may still top up collateral: the deposit scales the auction's start and
  floor prices to the enlarged position, keeping the per-NFT price, so a top-up can restore
  health but can neither reset the auction nor leave an expired auction's floor pricing NFTs
  added after it ran. A sale only settles if the position is still liquidatable at that
  moment, so a stale auction cannot sell a position that has recovered.

## Launch parameters

All three markets: max LTV 25%, liquidation LTV 40%.

| Market | Reference value | Debt cap | Wallet cap | Max NFTs | Keeper reward | Sale floor |
| --- | --- | --- | --- | --- | --- | --- |
| WIRED | 100% of oracle price | 2 ETH | 1 ETH | 3 | 5% | 70% |
| QUOTRON | 70% of oracle price | 1 ETH | 0.5 ETH | 3 | 5% | auction, 40% floor |
| SIPHON | 95% of oracle price | 0.35 ETH | 0.1 ETH | 50 | 8% | 60% |

The QUOTRON reference haircut is owner-tunable within hard bounds (10%–90%); the WIRED and
SIPHON reference values are fixed by their conversion rates and cannot be retuned. LTVs,
reward, sale floor and the per-wallet NFT cap also have hard bounds in the contract.

## Risks

- **Third-party control.** WIRED token and collection are upgradeable proxies (third-party
  multisig); QUOTRON is single-owner UUPS with a pause; the SIPHON collection owner can swap
  its transfer validator. Any of these can freeze deposits, returns or liquidations, or change
  conversion terms. The caps are sized so a total freeze is survivable, and the guardian can
  pause new risk instantly, but collateral already posted cannot be extracted against a
  hostile or frozen collection.
- **WIRED staking lock.** Most activated WIRED NFTs are staked until 2027-03-26 and cannot
  transfer at all. Demand at launch is limited to the unstaked minority.
- **Rarity premium is destroyed at liquidation.** Redeem pays exactly 1 WIRED and surface
  pays exactly 0.95 SIPHON, whatever the NFT might have sold for. Borrowers of rare pieces
  should understand liquidation values them as fungible. The QUOTRON auction preserves the
  NFT, but its market is thin: a 3-day Dutch auction may clear well below the reference
  value, or not at all until restarts walk the price down. Lenders in the QUOTRON pool bear
  that gap, bounded by the 1 ETH debt cap and the 30% reference haircut.
- **Rewards in custody.** WIRED rewards accrue to NFTs held by the vault. They are not
  claimed during the loan; they return with the NFT on withdrawal and are only claimed into
  liquidation proceeds. A borrower who wants rewards paid out must withdraw the NFT (which
  may require repaying first).
- **Unregistered NFTs.** A plain `transferFrom` deposit registers nothing and earns no
  borrowing power; recovery needs an owner rescue. The app must force `safeTransferFrom`.
- **Oracle dependence.** Reference values come from the fungible oracles. The same TWAP,
  circuit-breaker and staleness protections apply as in the fungible markets, and the keeper
  must poke these oracles as it does today. An unsafe oracle blocks borrows and
  debt-carrying withdrawals; debt-free withdrawal and repayment never depend on it.
- **Whole-position liquidation.** There is no partial liquidation: a liquidatable position
  converts or auctions every NFT it holds. The per-wallet caps keep positions small, and
  25%/40% LTVs leave a wide buffer, but borrowers should not post NFTs they cannot lose
  together.

## Opening checklist (Safe)

The deploy script leaves every market closed. For each market, in order:

1. Verify the deployed addresses, parameters, guardian (Safe) and pending ownership against
   this document; verify the liquidators point at the new vaults.
2. Accept ownership of pool, vault and liquidator from the Safe.
3. Add the market's oracle to the keeper if not already covered (the oracles are shared with
   the fungible markets, so this is a check, not a change).
4. Set the pool `depositCap` to the intended lender limit and seed lender ETH.
5. Unpause deposits, then borrows, in the vault.
6. Run one small end-to-end loan per market (push deposit, borrow, repay, withdraw the same
   tokenId) before announcing.
7. Later, hand vault and pool ownership to the timelock, keeping the Safe as guardian, as
   with the fungible markets.

## Frontend

The app page is `#nft-loans` (per collection: `#nft-loans/wired`, `#nft-loans/quotron`,
`#nft-loans/siphon`), and it is behind build-time configuration: a collection appears only
when both `VITE_NFT_<COLLECTION>_POOL` and `VITE_NFT_<COLLECTION>_VAULT` are set to valid
addresses (the build refuses a half-configured pair). With no such envs there is no page and
no nav link, and the page code is a lazily loaded chunk that is never fetched, so the live
site is unchanged until a market is deployed and configured. The page verifies on-chain that
the configured vault reports the expected kind, collection, token, pool and oracle before
offering any transaction, and reads terms, caps, pauses, position, LTV and auction state
from the contracts rather than hard-coding them.

The collections are not ERC721Enumerable, so the page cannot list a wallet's NFTs from the
contracts alone. The borrower enters a token id and the page verifies it on-chain (exists,
owned by the wallet, right kind — WIRED `permanent`, QUOTRON `isHardwired` — and not already
registered) before offering the push deposit via `safeTransferFrom`. Borrow, repay
(`repayFor`, or `repayAndCancelAuction` while a QUOTRON auction is live) and per-tokenId
withdrawal of the exact same NFT are on the same page, with the liquidation and
plain-transfer warnings next to the actions they affect.
