// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

import {IInkVaultPool} from "../interfaces/IInkVaultPool.sol";
import {IInkVaultLiquidator} from "../interfaces/IInkVaultLiquidator.sol";
import {IWETH} from "../interfaces/external/IChimeraToken404.sol";
import {IWiredCollection, IWiredToken, IWiredRewards, ISiphonCollection} from "./NftCollections.sol";

/// @title NftLiquidationLib
/// @notice Conversion-liquidation and proceeds-settlement logic for InkNftVault, split into an
/// external library so the vault implementation fits the EIP-170 contract size limit. Called by
/// delegatecall from the vault: `address(this)` is the vault, so balances, approvals and payouts
/// behave exactly as if this code lived in the vault. Error and event signatures match the
/// vault's, so revert selectors and log topics are unchanged.
library NftLiquidationLib {
    using SafeERC20 for IERC20;

    uint256 internal constant BPS = 10_000;
    /// @notice Gas forwarded when paying out in native ETH; WETH fallback on failure.
    uint256 internal constant PAYOUT_ETH_GAS = 50_000;

    struct Ctx {
        uint8 kind; // InkNftVault.Kind: 0 Wired, 2 Siphon (Quotron never converts)
        address collection;
        address token;
        address weth;
        address rewards;
        address liquidator;
        uint256 minSaleBps;
    }

    event Payout(address indexed to, uint256 amount, bool asWeth);

    error LiquidatorShortfall();
    error TransferFailed();

    /// @dev Convert a detached position to the fungible token and sell it, enforcing the
    /// sale floor on total proceeds (rewards included). Returns total WETH proceeds.
    function convertAndSell(Ctx calldata ctx, uint256[] memory ids, uint256 value, uint256 minProceeds)
        external
        returns (uint256 proceeds)
    {
        uint256 rewardsProceeds;
        uint256 fungible;
        if (ctx.kind == 0) {
            rewardsProceeds = _claimWiredRewards(ctx, ids);
            fungible = _redeemWired(ctx, ids);
        } else {
            fungible = _surfaceSiphon(ctx, ids);
        }
        uint256 floorTotal = value * ctx.minSaleBps / BPS;
        if (minProceeds > floorTotal) floorTotal = minProceeds;
        uint256 saleFloor = floorTotal > rewardsProceeds ? floorTotal - rewardsProceeds : 0;
        proceeds = rewardsProceeds + _sell(ctx, fungible, saleFloor);
    }

    /// @dev Claim every NFT's pending rewards into the vault and pay the credit out, so the
    /// rewards add to the liquidation proceeds instead of dying with the redeemed NFTs.
    /// Best-effort: a rewards outage must not block the liquidation itself, so failures are
    /// swallowed and only what actually arrived (WETH, or ETH wrapped here) is counted.
    function _claimWiredRewards(Ctx calldata ctx, uint256[] memory ids) internal returns (uint256 claimed) {
        IWETH weth = IWETH(ctx.weth);
        uint256 wethBefore = weth.balanceOf(address(this));
        uint256 ethBefore = address(this).balance;
        for (uint256 i; i < ids.length; ++i) {
            try IWiredCollection(ctx.collection).claimRewards(ids[i]) {} catch {}
        }
        try IWiredRewards(ctx.rewards).claimCredit() {} catch {}
        uint256 ethDelta = address(this).balance - ethBefore;
        if (ethDelta > 0) weth.deposit{value: ethDelta}();
        claimed = weth.balanceOf(address(this)) - wethBefore;
    }

    /// @dev Redeem each NFT for its fungible backing. Returns what actually arrived, so a
    /// future fee in the (upgradeable) token would show up as lower proceeds against the sale
    /// floor rather than as stuck accounting.
    function _redeemWired(Ctx calldata ctx, uint256[] memory ids) internal returns (uint256 fungible) {
        IERC20 token = IERC20(ctx.token);
        uint256 before = token.balanceOf(address(this));
        for (uint256 i; i < ids.length; ++i) {
            IWiredToken(ctx.token).redeem(ids[i]);
        }
        fungible = token.balanceOf(address(this)) - before;
        if (fungible == 0) revert LiquidatorShortfall();
    }

    /// @dev Surface creatures for exactly 0.95 SIPHON each. Any other `changeOut` would attach
    /// a swap to the conversion; the empty data and exact amount keep it a plain conversion.
    function _surfaceSiphon(Ctx calldata ctx, uint256[] memory ids) internal returns (uint256 fungible) {
        IERC20 token = IERC20(ctx.token);
        uint256 before = token.balanceOf(address(this));
        ISiphonCollection(ctx.collection).surface(ids, 0.95e18 * ids.length, address(this), "");
        fungible = token.balanceOf(address(this)) - before;
        if (fungible == 0) revert LiquidatorShortfall();
    }

    /// @dev Send the fungible token to the vault's dedicated liquidator and sell it.
    /// Returns the WETH that actually arrived.
    function _sell(Ctx calldata ctx, uint256 amount, uint256 minWethOut) internal returns (uint256 proceeds) {
        IERC20(ctx.token).safeTransfer(ctx.liquidator, amount);
        IWETH weth = IWETH(ctx.weth);
        uint256 wethBefore = weth.balanceOf(address(this));
        uint256 reported = IInkVaultLiquidator(ctx.liquidator).sellCollateral(amount, minWethOut, address(this));
        proceeds = weth.balanceOf(address(this)) - wethBefore;
        if (proceeds < reported || proceeds < minWethOut) revert LiquidatorShortfall();
    }

    /// @dev Split `proceeds` (held as WETH), repay the pool, write off any shortfall, and pay
    /// the reward and the borrower surplus out. The keeper reward is subordinated to the
    /// lenders (the N-1 lesson from the fungible markets): lenders are made whole before the
    /// keeper earns anything, and in a deeper shortfall every wei goes to the lenders first.
    function settle(
        address pool_,
        address weth_,
        address borrower,
        uint256 proceeds,
        uint256 debt,
        address rewardRecipient,
        uint256 liquidationRewardBps
    ) external returns (uint256 repaid, uint256 reward, uint256 badDebt) {
        IInkVaultPool pool = IInkVaultPool(pool_);
        uint256 toRepay;
        uint256 surplus;
        uint256 fullCost = debt + debt * liquidationRewardBps / BPS;
        if (proceeds >= fullCost) {
            toRepay = debt;
            reward = fullCost - debt;
            surplus = proceeds - fullCost;
        } else {
            toRepay = debt < proceeds ? debt : proceeds;
            reward = proceeds - toRepay;
        }
        if (toRepay > 0) {
            IERC20(weth_).forceApprove(pool_, toRepay);
            repaid = pool.repayWithWETH(borrower, toRepay);
            surplus += toRepay - repaid;
        }
        badDebt = pool.debtOf(borrower);
        if (badDebt > 0) pool.writeOff(borrower, badDebt);
        _payOut(weth_, rewardRecipient, reward);
        _payOut(weth_, borrower, surplus);
    }

    /// @dev Pay `amount` of the vault's WETH out as native ETH, falling back to WETH when the
    /// recipient rejects ETH, so a payout can never block a liquidation or an auction.
    function _payOut(address weth_, address to, uint256 amount) internal {
        if (amount == 0) return;
        IWETH(weth_).withdraw(amount);
        payEthOrWeth(weth_, to, amount);
    }

    function payEthOrWeth(address weth_, address to, uint256 amount) public {
        (bool ok,) = payable(to).call{value: amount, gas: PAYOUT_ETH_GAS}("");
        if (!ok) {
            IWETH weth = IWETH(weth_);
            weth.deposit{value: amount}();
            if (!weth.transfer(to, amount)) revert TransferFailed();
        }
        emit Payout(to, amount, !ok);
    }
}
