# SIPHON market (deployed, closed, opening gradually)

A third, separate lending pool for SIPHON, sharing nothing with the WIRED or QUOTRON pools but the
code. This document records what was verified on-chain, how the market is designed, and how it
opens. The contracts are deployed on Ink mainnet (chain id 57073) and owned by the Safe, and the
market is closed: the pool deposit cap is 0 and borrowing and collateral are paused
(`borrowPaused` and `collateralPaused` are both true). Nothing can be lent, posted or borrowed
until the Safe opens it gradually, in steps, by raising the deposit cap and unpausing collateral
and borrowing. The frontend reads those pauses and caps on-chain and shows the market as not open
yet until each step actually happens.

## Deployed contracts (Ink, 57073)

| Contract | Address |
| --- | --- |
| SIPHON token | `0xECFEF29306BFC7b8d4cE714A289a54f251e06338` |
| Pool (`InkVaultPool`) | `0xD331d6942E05d87564E351f51aD68a8522670207` |
| Vault (`SiphonCollateral`) | `0xDBa9633FfBaae15f775d728014AfCec832A47a88` |
| Oracle (`SiphonOracle`) | `0x436b559C09D62E663879d1Fcf526e195261d4A44` |
| Liquidator (`SiphonLiquidator`) | `0x1816f278a68c6f32Ea18D5df71170CeC6cDe2713` |

The Safe owns all four Inkpawn contracts and is also set as the vault's pause guardian, so it can
pause or unpause borrowing and collateral instantly without waiting on ownership mechanics. The
deployed parameters are the conservative launch values in the table below: 0.35 ETH global debt
cap, 0.1 ETH per-wallet debt cap, 25% max LTV, 40% liquidation LTV, and a collateral cap of
50 SIPHON per wallet, already set at deployment. The one deliberate exception is the pool deposit
cap, which is 0 while the market is closed; the 1 ETH figure below is the proposed first opening
step for the Safe to set, not a live value. The deployed code already includes the audit fixes
N-1 (the liquidation keeper reward is subordinated to lenders in a shortfall, so it is paid only
from proceeds left after lenders are repaid in full) and L-2.

## What SIPHON is

SIPHON ("Siphons") is a fungible coin on Ink. One whole coin can be converted into a creature NFT
through a separate contract; converting a creature back returns 0.95 SIPHON, and the 5% is burned.
Only the fungible coin is collateral here. The NFT is never taken: it is a different asset with a
5% exit burn, a random draw, and no fungible market price, and the vault could not sell it through
the pool.

The coin itself is a plain ERC20: holding it mints nothing and there is no skip-NFT switch. It
trades on Hookit, a Uniswap v4 launchpad, paired with HKT (HOOKIT) rather than ETH. HKT in turn
trades against ETH. So every price and every liquidation crosses two pools and pays two hook fees:
SIPHON -> HKT -> ETH.

## Verified on-chain (2026-12-28, block 64952255)

Read directly from Ink mainnet (chain id 57073) via the public RPC, the Hookit factories'
`poolKeyOfMarket`, the PoolManager storage, and Hookit router quotes. Pool keys were hashed back
to the pool ids to confirm them.

| Fact | Value |
| --- | --- |
| SIPHON token | `0xECFEF29306BFC7b8d4cE714A289a54f251e06338`, "Siphons", 18 decimals |
| SIPHON total supply | 9,517.28 (burns as creatures convert back, so it only falls) |
| HKT token | `0xcf010BA185Fd6ee6027b141e2C32614D673f8258`, "HOOKIT", 18 decimals |
| HKT total supply | about 904.3 million (1 billion at launch; fees burn it) |
| PoolManager (both pools) | `0x360E68faCcca8cA495c1B759Fd9EEe466db9FB32` (same as WIRED) |
| SIPHON/HKT pool id | `0x3127063f493c97df552b55525dbeff328ea5b4e0229a423e508fb22720f5f22d` |
| SIPHON/HKT key | currency0 HKT, currency1 SIPHON, fee 0, tick spacing 60, hooks `0xE6486Ee5C2004D070443b29B5Cf4672133523FFf` (MasterLaunchHookV3, URC-5 404) |
| SIPHON launch | factory `0xa770FDc230ac498563279D00d0519Ece7b04f109`, launch id 111; pool created at block 64834004 (2026-12-27) |
| HKT/ETH pool id | `0xdc2f8c6d0a436fd2fb35c1003caf4acb25da7b58bd1475c7039917a30cb3ad59` |
| HKT/ETH key | currency0 native ETH, currency1 HKT, fee 0, tick spacing 60, hooks `0xBD7E7815C640a67cAbD9a93A15D1f250AAeeaAc8` (MasterLaunchHook) |
| HKT launch | factory `0xAB6eaE3092AE574BEF0A16505FDf137072DCafdd`, launch id 2 |
| Spot at verification | 10,197.69 HKT per SIPHON; 0.0000053764 ETH per HKT; 0.054827 ETH per SIPHON gross |
| Virtual reserves | SIPHON pool: about 1,074 SIPHON / 10.95M HKT (58.84 ETH of HKT depth). HKT pool: 104.76 ETH / 19.49M HKT |
| Router quotes | Sell 1 SIPHON -> 9,882.56 HKT. Sell 10,000 HKT -> 0.053199 ETH. Sell 1 SIPHON -> 0.052574 ETH through both hops |
| Hook fees implied | 3% on the HKT a SIPHON sale receives (1% Hookit base + 2% hook tax), 1% on the ETH an HKT sale receives; 3.97% combined. The project's own FAQ also states a 3% trade fee |
| Max swap | The SIPHON hook refuses swaps above 1% of supply: selling 95.17 SIPHON worked, 95.20 reverted. Buying is capped the same way in SIPHON terms |
| Anti-MEV | The HKT pool's hook allows one swap per block (confirmed on a fork: a second HKT sale in the same block reverts) |
| LP / protocol swap fees | 0 pips on both pools at verification (read live in the quote math anyway) |

Not verified, and not assumed anywhere in the code: who can withdraw either pool's liquidity and
whether it is locked, whether the SIPHON or HKT token contracts are upgradeable or pausable, and
the exact hook module configuration beyond the behavior above. Hookit's docs say launch liquidity
is locked in range and hook settings freeze at launch, but that was not independently confirmed
for these two pools. Treat both tokens and both hooks as trusted third parties until checked.

## Contracts

| Contract | Role |
| --- | --- |
| `SiphonPools` (library) | Addresses, pool keys, two-hop spot price, per-hop quotes, ETH depth of each hop |
| `SiphonOracle` | Own TWAP of the combined spot, circuit breaker, liquidity floor (inherits `InkVaultOracle`) |
| `SiphonCollateral` | Collateral vault (inherits `InkVaultCollateral`) plus a per-wallet collateral cap |
| `SiphonLiquidator` | Sells SIPHON -> HKT -> ETH in one PoolManager unlock, pays the vault in WETH |
| `DeploySiphon.s.sol` | Deployed the separate pool/vault/oracle/liquidator above, closed, now owned by the Safe |

Two small base-contract changes support this market and change nothing for WIRED/QUOTRON: the
oracle's liquidation-fee cap is overridable (SIPHON must net both fees, 3.97%, not WIRED's 3%),
and `depositCollateral` is virtual so the Siphon vault can enforce its cap.

## Pricing

Neither pool has a built-in TWAP, so the oracle records its own observations of the combined gross
spot (HKT per SIPHON times ETH per HKT) and averages them, exactly as for WIRED. A move in either
pool moves the price; an attacker must push and hold both pools to move the TWAP.

- Lending price = `min(spot, twap)`, net of the combined 3.97% hook fees.
- Liquidation price = `twap`, net of the same 3.97%. The live spot plays no part.
- TWAP window 1 hour (WIRED: 30 minutes), max deviation 10% (WIRED: 15%), max staleness 10 minutes.
  Each recorded observation still steps at most 10% from the previous one.
- Lending stops when the thinner hop's ETH depth falls below 75% of what it was at deployment
  (WIRED: 50%, QUOTRON: 90% of full-range liquidity). Depth is the quote-side virtual reserve of
  each pool valued in ETH; the SIPHON hop was the thinner one at verification (58.84 vs 104.76 ETH).
  Because depth is valued at spot, a large price move alone can move it; that is accepted, and the
  owner can retune `minLiquidity`.
- The hook fees are constants, not a live read: the hooks expose no fee view that could be
  verified. They were measured from router quotes and real fork sales, and Hookit freezes hook
  settings at launch. If the real fees ever differ, the oracle price is wrong by the difference;
  re-check with a router quote before opening and after any Hookit change.

## Liquidation

The liquidator crosses both pools in one unlock: sell SIPHON for HKT, then sell exactly the HKT
received for ETH, wrap it, and pay the vault. Each swap delta is already net of that hop's hook
fee. Slippage is checked against the vault's floor inside the callback, so a bad sale reverts
whole. No HKT or SIPHON is left behind.

Two hook rules shape liquidations:

- **Max swap.** A liquidation sells a position's whole collateral in one swap, and the SIPHON hook
  refuses swaps above 1% of supply (about 95 SIPHON today, falling as supply burns). A position
  larger than that could never be liquidated, so `SiphonCollateral` caps collateral per wallet
  (50 SIPHON as deployed, hard ceiling 90 in the setter). The cap was set to 50 SIPHON per wallet
  at deployment, so it is already in force for the day collateral unpauses; deposits still fail
  closed while collateral is paused. The owner must lower it if supply falls toward it.
- **Anti-MEV.** The HKT pool allows one swap per block. A liquidation landing in a block where
  that pool already swapped reverts; the caller retries in the next block. The 8% liquidation
  reward (WIRED: 5%) pays for the extra hop and the retry risk.

The sale floor is 60% of value at the liquidation price (WIRED: 70%): two hops of fees are already
netted in the price, but two hops of price impact are not, and they must not block a legitimate
liquidation. A partial liquidation tranche (below) uses a 35% floor.

## Launch parameters (deployed values, market still closed)

| Parameter | SIPHON deployed | WIRED/QUOTRON launch | Why |
| --- | --- | --- | --- |
| Global debt cap | 0.35 ETH | 0.7 ETH | Days-old token, two thin pools, volatile quote token |
| Per-wallet debt cap | 0.1 ETH | 0.7 ETH | Spread the small book across borrowers |
| Pool deposit cap | 0 ETH while closed; 1 ETH proposed as the first opening step | 2 ETH | Limits what lenders can lose |
| Max LTV to borrow | 25% | 35% | Both legs move double digits in a day |
| Liquidation LTV | 40% | 50% | Room for a ~37% fall from max LTV before liquidation |
| Liquidation reward | 8% of debt, paid only from proceeds left after lenders are repaid in full | 5% | Two hops, anti-MEV retries |
| Minimum sale result | 60% of TWAP value | 70% | Two hops of price impact |
| Partial liquidation | 50% tranche, 35% floor, 30m cooldown, enabled at deployment | disabled on live vaults until enabled | Clears part of a position when a crash blocks the full sale; a tranche also stays well under the hook max swap |
| Collateral cap per wallet | 50 SIPHON | none | Hook max swap is about 95 SIPHON and falling |
| TWAP window / deviation | 1h / 10% | 30m / 15% | Two pools to push, thinner books |
| Liquidity floor | 75% of deployment depth | 50% (WIRED) | A sale needs both hops alive |
| Minimum loan | 0.01 ETH (contract) | same | Worth a liquidator's gas |

At the verification price, max LTV against the wallet cap needs about 7.6 SIPHON, and the whole
0.35 ETH book needs about 27 SIPHON of collateral: about 2.5% of the SIPHON pool's coin side.
Selling that much at once would move the first hop by roughly 5% before fees, which is why the
caps, not the LTV, are the real protection, as with WIRED.

## Risks and open questions

- **HKT is the quote.** SIPHON can fall in ETH terms without a single SIPHON trade, purely through
  HKT. The oracle sees it (the price is the product), but borrowers carry two assets' volatility.
- **Trust in Hookit contracts.** The hooks take the fees, enforce the max swap and anti-MEV, and
  could in principle behave differently than observed. Liquidity lock and token upgradeability
  are unverified (see above). The creature contract is new and, by its own site's account, has had
  no firm audit; it is not used here, but conversions burn supply and so shrink the max swap.
- **Fee constants.** If Hookit ever changes the base fee or the hook tax, quotes and the oracle
  drift until the constants are updated and the liquidator/oracle redeployed.
- **Thin, young market.** The SIPHON pool was a day old at verification with about 59 ETH of
  quote depth. Prices, depth and the max swap will all move; re-verify every number in the table
  before opening, and expect to keep the caps small for a while.
- **Keeper.** The oracle needs a poke at least every 10 minutes or lending and liquidations stop
  until a full hour of fresh observations exists. One keeper process can serve all markets, but it
  must know about this oracle.
- **Partial liquidations.** The deployed vault allows one 50% tranche per position per
  30 minutes at a 35% floor, so a crash that blocks the full sale still clears part of a
  position, and each tranche stays well under the hook max swap. A full liquidation still
  sells the whole position: a borrower who posts 50 SIPHON against 0.1 ETH of debt loses
  all of it if that runs first, with the surplus back in ETH after the sale.
- Open: should the deposit cap and debt cap rise only after a hold-attack run like
  `HoldAttack.t.sol` / `QuotronAttacks.t.sol` at the new caps? Recommended before any increase.

## Opening checklist (Safe)

Done: the contracts are deployed closed at the addresses above, the Safe owns the pool, vault,
oracle and liquidator, the Safe is set as the vault's pause guardian, and the launch parameters
(including the 50 SIPHON per-wallet collateral cap) are set. What remains is the gradual opening,
each step a Safe decision:

1. Re-verify the verified-on-chain table before opening: pool keys, fees by router quote, depths,
   supply and max swap. Update constants (and redeploy if needed) if anything moved.
2. Add the oracle to the keeper and let it record a full 1-hour TWAP window before opening.
3. Safe sets a first pool deposit cap (1 ETH proposed), then unpauses collateral, then borrowing,
   in that order and not necessarily in one transaction, watching each step.
4. Watch the first loans and the first liquidation closely; keep the caps where they are until
   the market has depth and history, and only raise them after the hold-attack check noted above.

PAWN staking is separate from this market and is live: the staking vault is
`0x45fa4BF960724f06D9B9A08C6494c204b26b4C54` on Ink. Nothing about the SIPHON market changes
staking, and staking does not open this market.
