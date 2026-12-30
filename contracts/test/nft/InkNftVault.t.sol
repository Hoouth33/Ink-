// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";

import {InkVaultPool} from "../../src/InkVaultPool.sol";
import {InkNftVault} from "../../src/nft/InkNftVault.sol";
import {MockWETH, MockOracle, MockLiquidator} from "../mocks/Mocks.sol";
import {MockNftToken, MockNftCollection, MockRewards} from "./NftMocks.sol";

/// @dev Unit tests for the NFT vault against mocks. One market is deployed per kind, with the
/// launch parameters from DeployNftLoans (scaled prices: WIRED 4 ETH, QUOTRON 2 ETH,
/// SIPHON 0.05 ETH per fungible token).
abstract contract NftVaultBase is Test {
    address internal owner = makeAddr("owner");
    address internal guardian = makeAddr("guardian");
    address internal lender = makeAddr("lender");
    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");
    address internal keeper = makeAddr("keeper");

    struct Market {
        InkVaultPool pool;
        InkNftVault vault;
        MockNftCollection collection;
        MockNftToken token;
        MockOracle oracle;
        MockLiquidator liquidator;
        MockRewards rewards;
    }

    MockWETH internal weth;
    Market internal wired;
    Market internal quotron;
    Market internal siphon;

    function setUp() public virtual {
        vm.warp(1_800_000_000);
        weth = new MockWETH();
        vm.deal(address(this), 1_000 ether);
        vm.deal(lender, 1_000 ether);
        vm.deal(alice, 100 ether);
        vm.deal(bob, 100 ether);
        vm.deal(keeper, 100 ether);

        wired = _deploy(InkNftVault.Kind.Wired, 4 ether, _params(2 ether, 1 ether, 3, 500, 7_000, 10_000));
        quotron = _deploy(InkNftVault.Kind.Quotron, 2 ether, _params(1 ether, 0.5 ether, 3, 500, 0, 7_000));
        siphon = _deploy(InkNftVault.Kind.Siphon, 0.05 ether, _params(0.35 ether, 0.1 ether, 50, 800, 6_000, 9_500));
    }

    function _params(
        uint256 globalCap,
        uint256 walletCap,
        uint256 maxNfts,
        uint256 rewardBps,
        uint256 minSaleBps,
        uint256 referenceBps
    ) internal pure returns (InkNftVault.Params memory) {
        return InkNftVault.Params(2_500, 4_000, rewardBps, minSaleBps, globalCap, walletCap, maxNfts, referenceBps);
    }

    function _deploy(InkNftVault.Kind kind, uint256 price, InkNftVault.Params memory params)
        internal
        returns (Market memory m)
    {
        m.token = new MockNftToken();
        m.rewards = new MockRewards();
        vm.deal(address(m.rewards), 10 ether);
        m.collection = new MockNftCollection(m.token, m.rewards);
        m.token.setCollection(m.collection);
        m.oracle = new MockOracle(price, address(m.token));

        address liquidatorAddr;
        if (kind != InkNftVault.Kind.Quotron) {
            m.liquidator = new MockLiquidator(address(m.token), address(weth));
            m.liquidator.setRate(price);
            liquidatorAddr = address(m.liquidator);
            // Fund the liquidator with WETH to pay out sales.
            weth.deposit{value: 100 ether}();
            weth.transfer(liquidatorAddr, 100 ether);
        }

        m.pool = InkVaultPool(
            payable(new ERC1967Proxy(
                    address(new InkVaultPool(address(weth))),
                    abi.encodeCall(InkVaultPool.initialize, (owner, address(0)))
                ))
        );
        m.vault = InkNftVault(
            payable(new ERC1967Proxy(
                    address(
                        new InkNftVault(
                            kind,
                            address(m.collection),
                            address(m.token),
                            address(weth),
                            kind == InkNftVault.Kind.Wired ? address(m.rewards) : address(0)
                        )
                    ),
                    abi.encodeCall(
                        InkNftVault.initialize,
                        (owner, address(m.pool), address(m.oracle), liquidatorAddr, guardian, params)
                    )
                ))
        );
        vm.startPrank(owner);
        m.pool.setVault(address(m.vault));
        m.pool.setDepositCap(100 ether);
        m.vault.setDepositPaused(false);
        m.vault.setBorrowPaused(false);
        vm.stopPrank();
        if (kind != InkNftVault.Kind.Quotron) m.liquidator.setVault(address(m.vault));

        vm.prank(lender);
        m.pool.deposit{value: 10 ether}();
    }

    /// @dev Mint a valid NFT of the market's kind to `who` and push it into the vault.
    function _deposit(Market memory m, InkNftVault.Kind kind, address who, uint256 id) internal {
        m.collection.mint(who, id, true);
        if (kind == InkNftVault.Kind.Quotron) m.token.setHardwired(id, true);
        vm.prank(who);
        m.collection.safeTransferFrom(who, address(m.vault), id);
    }
}

contract InkNftVaultTest is NftVaultBase {
    // ---- Deposit validation ----

    function test_depositPush_registersExactTokenId() public {
        _deposit(wired, InkNftVault.Kind.Wired, alice, 66);
        assertEq(wired.vault.registeredOwner(66), alice);
        assertEq(wired.vault.positionCount(alice), 1);
        assertEq(wired.vault.tokenIdsOf(alice)[0], 66);
        assertEq(wired.collection.ownerOf(66), address(wired.vault));
        assertEq(wired.vault.totalNfts(), 1);
        // The WIRED vault opted out of dark NFTs at initialize.
        assertTrue(wired.token.skipNFT(address(wired.vault)));
    }

    function test_deposit_darkWiredReverts() public {
        wired.collection.mint(alice, 1, false); // dark, not permanent
        vm.prank(alice);
        vm.expectRevert(InkNftVault.InvalidNft.selector);
        wired.collection.safeTransferFrom(alice, address(wired.vault), 1);
        assertEq(wired.collection.ownerOf(1), alice);
    }

    function test_deposit_nonHardwiredQuotronReverts() public {
        quotron.collection.mint(alice, 1, true);
        // isHardwired left false.
        vm.prank(alice);
        vm.expectRevert(InkNftVault.InvalidNft.selector);
        quotron.collection.safeTransferFrom(alice, address(quotron.vault), 1);
    }

    function test_deposit_wrongCollectionReverts() public {
        // A SIPHON creature pushed into the WIRED vault.
        siphon.collection.mint(alice, 7, true);
        vm.prank(alice);
        vm.expectRevert(InkNftVault.WrongCollection.selector);
        siphon.collection.safeTransferFrom(alice, address(wired.vault), 7);
    }

    function test_deposit_siphonCreatureAccepted() public {
        _deposit(siphon, InkNftVault.Kind.Siphon, alice, 2225);
        assertEq(siphon.vault.registeredOwner(2225), alice);
        // Reference value is 95% of the 0.05 ETH fungible price.
        assertEq(siphon.vault.collateralValue(alice), 0.0475 ether);
    }

    function test_deposit_nftCapPerWallet() public {
        for (uint256 id = 1; id <= 3; ++id) {
            _deposit(wired, InkNftVault.Kind.Wired, alice, id);
        }
        wired.collection.mint(alice, 4, true);
        vm.prank(alice);
        vm.expectRevert(InkNftVault.NftCapExceeded.selector);
        wired.collection.safeTransferFrom(alice, address(wired.vault), 4);
    }

    function test_deposit_plainTransferUnregisteredAndRescuable() public {
        wired.collection.mint(alice, 9, true);
        vm.prank(alice);
        wired.collection.transferFrom(alice, address(wired.vault), 9); // no hook, no registration
        assertEq(wired.vault.registeredOwner(9), address(0));
        assertEq(wired.vault.positionCount(alice), 0);

        vm.prank(owner);
        wired.vault.rescueUnregistered(9, alice);
        assertEq(wired.collection.ownerOf(9), alice);
    }

    function test_rescue_registeredCollateralCannotBeRescued() public {
        _deposit(wired, InkNftVault.Kind.Wired, alice, 10);
        vm.prank(owner);
        vm.expectRevert(InkNftVault.AlreadyRegistered.selector);
        wired.vault.rescueUnregistered(10, owner);
    }

    // ---- Borrow / repay / withdraw ----

    function test_borrow_upToMaxLtvAndCaps() public {
        _deposit(wired, InkNftVault.Kind.Wired, alice, 1); // value 4 ETH, max LTV 25% = 1 ETH
        assertEq(wired.vault.maxBorrow(alice), 1 ether);

        vm.prank(alice);
        vm.expectRevert(InkNftVault.ExceedsMaxLtv.selector);
        wired.vault.borrow(1 ether + 1);

        uint256 before = alice.balance;
        vm.prank(alice);
        wired.vault.borrow(1 ether);
        assertEq(alice.balance - before, 1 ether);
        assertEq(wired.pool.debtOf(alice), 1 ether);
    }

    function test_borrow_walletAndGlobalCaps() public {
        // QUOTRON: reference 70% of 2 ETH = 1.4 ETH per NFT; 3 NFTs = 4.2 ETH, 25% = 1.05 ETH,
        // so the 0.5 ETH wallet cap binds before LTV.
        for (uint256 id = 1; id <= 3; ++id) {
            _deposit(quotron, InkNftVault.Kind.Quotron, alice, id);
        }
        vm.prank(alice);
        vm.expectRevert(InkNftVault.ExceedsWalletCap.selector);
        quotron.vault.borrow(0.5 ether + 1);

        vm.prank(owner);
        quotron.vault.setGlobalDebtCap(0.4 ether);
        vm.prank(alice);
        vm.expectRevert(InkNftVault.ExceedsGlobalCap.selector);
        quotron.vault.borrow(0.5 ether);
    }

    function test_repayAndWithdraw_returnsSameTokenId() public {
        _deposit(wired, InkNftVault.Kind.Wired, alice, 66);
        _deposit(wired, InkNftVault.Kind.Wired, alice, 67);
        vm.prank(alice);
        wired.vault.borrow(1 ether);

        // Withdrawing one of two leaves 4 ETH backing 1 ETH debt: exactly max LTV, allowed.
        vm.prank(alice);
        wired.vault.withdrawNft(66, alice);
        assertEq(wired.collection.ownerOf(66), alice);

        // Withdrawing the last one while in debt is not.
        vm.prank(alice);
        vm.expectRevert(InkNftVault.ExceedsMaxLtv.selector);
        wired.vault.withdrawNft(67, alice);

        vm.prank(alice);
        wired.pool.repayFor{value: 1 ether}(alice);
        assertEq(wired.pool.debtOf(alice), 0);
        vm.prank(alice);
        wired.vault.withdrawNft(67, bob); // debt-free withdrawal to any address
        assertEq(wired.collection.ownerOf(67), bob);
        assertEq(wired.vault.totalNfts(), 0);
    }

    function test_withdraw_notOwnerReverts() public {
        _deposit(wired, InkNftVault.Kind.Wired, alice, 5);
        vm.prank(bob);
        vm.expectRevert(InkNftVault.NotPositionOwner.selector);
        wired.vault.withdrawNft(5, bob);
    }

    function test_borrow_oracleUnsafeReverts() public {
        _deposit(wired, InkNftVault.Kind.Wired, alice, 5);
        wired.oracle.set(4 ether, false);
        vm.prank(alice);
        vm.expectRevert(InkNftVault.OracleUnsafe.selector);
        wired.vault.borrow(0.1 ether);
    }

    // ---- Guardian pause ----

    function test_guardian_pausesDepositAndBorrowOnly() public {
        _deposit(wired, InkNftVault.Kind.Wired, alice, 1);
        vm.prank(alice);
        wired.vault.borrow(0.5 ether);

        vm.startPrank(guardian);
        wired.vault.setDepositPaused(true);
        wired.vault.setBorrowPaused(true);
        vm.stopPrank();

        // New deposits from a wallet without debt and new borrows are blocked.
        wired.collection.mint(bob, 2, true);
        vm.prank(bob);
        vm.expectRevert(InkNftVault.DepositPaused.selector);
        wired.collection.safeTransferFrom(bob, address(wired.vault), 2);
        vm.prank(alice);
        vm.expectRevert(InkNftVault.BorrowPaused.selector);
        wired.vault.borrow(0.1 ether);

        // A borrower with debt can still top up, repay, and withdraw.
        _deposit(wired, InkNftVault.Kind.Wired, alice, 3);
        vm.prank(alice);
        wired.pool.repayFor{value: 0.5 ether}(alice);
        vm.prank(alice);
        wired.vault.withdrawNft(1, alice);
        assertEq(wired.collection.ownerOf(1), alice);

        // The guardian has no other power.
        vm.prank(guardian);
        vm.expectRevert();
        wired.vault.setGlobalDebtCap(100 ether);
    }

    function test_bornPaused() public {
        // Fresh market straight from the deploy helper's initialize, before unpausing: use a
        // new vault proxy to observe the born state.
        MockNftToken token = new MockNftToken();
        MockRewards rewards = new MockRewards();
        MockNftCollection collection = new MockNftCollection(token, rewards);
        token.setCollection(collection);
        MockOracle oracle = new MockOracle(4 ether, address(token));
        MockLiquidator liquidator = new MockLiquidator(address(token), address(weth));
        InkNftVault vault = InkNftVault(
            payable(new ERC1967Proxy(
                    address(
                        new InkNftVault(
                            InkNftVault.Kind.Wired, address(collection), address(token), address(weth), address(rewards)
                        )
                    ),
                    abi.encodeCall(
                        InkNftVault.initialize,
                        (
                            owner,
                            address(wired.pool),
                            address(oracle),
                            address(liquidator),
                            guardian,
                            _params(2 ether, 1 ether, 3, 500, 7_000, 10_000)
                        )
                    )
                ))
        );
        assertTrue(vault.depositPaused());
        assertTrue(vault.borrowPaused());
        assertEq(vault.guardian(), guardian);
    }

    // ---- Conversion liquidation ----

    function test_liquidateWired_redeemsClaimsRewardsAndSplits() public {
        _deposit(wired, InkNftVault.Kind.Wired, alice, 66);
        wired.collection.setPendingRewards(66, 0.01 ether);
        vm.prank(alice);
        wired.vault.borrow(1 ether);

        // Price halves: value 2 ETH, liquidation threshold 40% = 0.8 ETH < 1 ETH debt.
        wired.oracle.set(2 ether, true);
        wired.liquidator.setRate(2 ether);
        assertTrue(wired.vault.isLiquidatable(alice));

        uint256 keeperBefore = keeper.balance;
        uint256 aliceBefore = alice.balance;
        vm.prank(keeper);
        uint256 proceeds = wired.vault.liquidate(alice, 0);
        // Sale of 1 WIRED at 2 ETH plus 0.01 ETH of claimed rewards.
        assertEq(proceeds, 2.01 ether);
        assertEq(wired.pool.debtOf(alice), 0);
        // Reward is 5% of the debt; surplus is the rest.
        assertEq(keeper.balance - keeperBefore, 0.05 ether);
        assertEq(alice.balance - aliceBefore, 0.96 ether);
        // The NFT was redeemed (burned) and the position is gone.
        vm.expectRevert();
        wired.collection.ownerOf(66);
        assertEq(wired.vault.positionCount(alice), 0);
    }

    function test_liquidateSiphon_surfacesAndSplits() public {
        _deposit(siphon, InkNftVault.Kind.Siphon, alice, 2225);
        _deposit(siphon, InkNftVault.Kind.Siphon, alice, 2226);
        // Value 2 * 0.0475 = 0.095 ETH; borrow the 0.1 wallet cap is above 25% LTV (0.02375).
        vm.prank(alice);
        siphon.vault.borrow(0.02 ether);

        siphon.oracle.set(0.02 ether, true); // value 0.038, threshold 0.0152 < 0.02 debt
        siphon.liquidator.setRate(0.02 ether);
        uint256 keeperBefore = keeper.balance;
        vm.prank(keeper);
        uint256 proceeds = siphon.vault.liquidate(alice, 0);
        // Surface paid 1.9 SIPHON, sold at 0.02 ETH each.
        assertEq(proceeds, 0.038 ether);
        assertEq(siphon.pool.debtOf(alice), 0);
        assertEq(keeper.balance - keeperBefore, 0.02 ether * 800 / 10_000);
        vm.expectRevert();
        siphon.collection.ownerOf(2225);
    }

    function test_liquidate_rewardSubordinatedAndWriteOff() public {
        _deposit(wired, InkNftVault.Kind.Wired, alice, 1);
        vm.prank(alice);
        wired.vault.borrow(1 ether);

        // Crash: value 1.2 ETH, threshold 0.48 < 1 debt. The sale only realises 0.9 ETH
        // (above the 70% floor of 0.84), less than the debt: lenders get every wei, the
        // keeper gets nothing, and the 0.1 ETH shortfall is written off.
        wired.oracle.set(1.2 ether, true);
        wired.liquidator.setFixedOut(0.9 ether);
        uint256 keeperBefore = keeper.balance;
        uint256 lenderShares = wired.pool.sharesOf(lender);
        vm.prank(keeper);
        wired.vault.liquidate(alice, 0);
        assertEq(keeper.balance, keeperBefore);
        assertEq(wired.pool.debtOf(alice), 0);
        assertEq(wired.pool.totalDebt(), 0);
        // Lender assets fell by the written-off 0.1 ETH (10 deposited, 1 lent, 0.9 back).
        assertApproxEqAbs(wired.pool.convertToAssets(lenderShares), 9.9 ether, 2);
    }

    function test_liquidate_healthyPositionReverts() public {
        _deposit(wired, InkNftVault.Kind.Wired, alice, 1);
        vm.prank(alice);
        wired.vault.borrow(0.5 ether);
        vm.prank(keeper);
        vm.expectRevert(InkNftVault.NotLiquidatable.selector);
        wired.vault.liquidate(alice, 0);
    }

    function test_liquidate_saleFloorBlocksDump() public {
        _deposit(wired, InkNftVault.Kind.Wired, alice, 1);
        vm.prank(alice);
        wired.vault.borrow(1 ether);
        wired.oracle.set(2 ether, true); // value 2, floor 70% = 1.4
        wired.liquidator.setFixedOut(1 ether); // a dumped sale
        vm.prank(keeper);
        vm.expectRevert(); // liquidator slippage against the floor
        wired.vault.liquidate(alice, 0);
        // Position untouched after the failed liquidation.
        assertEq(wired.vault.positionCount(alice), 1);
        assertEq(wired.pool.debtOf(alice), 1 ether);
    }

    function test_liquidateQuotron_revertsUseAuction() public {
        _deposit(quotron, InkNftVault.Kind.Quotron, alice, 1);
        vm.prank(alice);
        quotron.vault.borrow(0.3 ether);
        quotron.oracle.set(0.5 ether, true);
        vm.prank(keeper);
        vm.expectRevert(InkNftVault.AuctionKindOnly.selector);
        quotron.vault.liquidate(alice, 0);
    }

    // ---- QUOTRON Dutch auction ----

    function _quotronLiquidatable() internal {
        _deposit(quotron, InkNftVault.Kind.Quotron, alice, 1);
        // Reference value 1.4 ETH; borrow 0.35 (25%).
        vm.prank(alice);
        quotron.vault.borrow(0.35 ether);
        // Fungible price falls to 1 ETH: reference 0.7, threshold 0.28 < 0.35 debt.
        quotron.oracle.set(1 ether, true);
        assertTrue(quotron.vault.isLiquidatable(alice));
    }

    function test_auction_startDecayAndBuyMidway() public {
        _quotronLiquidatable();
        vm.prank(keeper);
        quotron.vault.startAuction(alice);
        // Starts at the 0.7 ETH reference value, floor 40% = 0.28 ETH.
        assertEq(quotron.vault.auctionPrice(alice), 0.7 ether);

        vm.warp(block.timestamp + 1.5 days);
        assertEq(quotron.vault.auctionPrice(alice), 0.49 ether);

        uint256 debt = quotron.pool.debtOf(alice); // includes 1.5 days of interest
        uint256 keeperBefore = keeper.balance;
        uint256 aliceBefore = alice.balance;
        vm.prank(bob);
        quotron.vault.buyAuction{value: 0.49 ether}(alice);
        // Buyer receives the exact NFT; debt repaid; starter earns 5% of the debt;
        // surplus goes to the borrower.
        assertEq(quotron.collection.ownerOf(1), bob);
        assertEq(quotron.pool.debtOf(alice), 0);
        assertEq(keeper.balance - keeperBefore, debt * 500 / 10_000);
        assertEq(alice.balance - aliceBefore, 0.49 ether - debt - debt * 500 / 10_000);
        assertEq(quotron.vault.auctionPrice(alice), 0);
    }

    function test_auction_locksPosition() public {
        _quotronLiquidatable();
        vm.prank(keeper);
        quotron.vault.startAuction(alice);

        // Borrows and withdrawals stay locked while the auction is live. Deposits do not:
        // topping up is a rescue path, covered by the top-up tests below.
        vm.prank(alice);
        vm.expectRevert(InkNftVault.AuctionActive.selector);
        quotron.vault.borrow(0.01 ether);
        vm.prank(alice);
        vm.expectRevert(InkNftVault.AuctionActive.selector);
        quotron.vault.withdrawNft(1, alice);
    }

    function test_auction_borrowerRepaysInFullAndCancels() public {
        _quotronLiquidatable();
        vm.prank(keeper);
        quotron.vault.startAuction(alice);

        uint256 aliceBefore = alice.balance;
        vm.prank(alice);
        quotron.vault.repayAndCancelAuction{value: 1 ether}(alice); // excess refunded
        assertEq(quotron.pool.debtOf(alice), 0);
        assertEq(aliceBefore - alice.balance, 0.35 ether);
        assertEq(quotron.vault.auctionPrice(alice), 0);

        // NFT is withdrawable again, same tokenId.
        vm.prank(alice);
        quotron.vault.withdrawNft(1, alice);
        assertEq(quotron.collection.ownerOf(1), alice);
    }

    function test_auction_expireAndRestartLower() public {
        _quotronLiquidatable();
        vm.prank(keeper);
        quotron.vault.startAuction(alice);

        vm.warp(block.timestamp + 3 days + 1);
        vm.prank(bob);
        vm.expectRevert(InkNftVault.AuctionExpired.selector);
        quotron.vault.buyAuction{value: 1 ether}(alice);

        // Restart begins at the previous floor (0.28 ETH) and decays to 40% of that.
        vm.prank(keeper);
        quotron.vault.startAuction(alice);
        assertEq(quotron.vault.auctionPrice(alice), 0.28 ether);

        vm.warp(block.timestamp + 3 days);
        assertEq(quotron.vault.auctionPrice(alice), 0.112 ether);
        // A sale at the floor does not cover the 0.35 ETH debt: lenders take every wei,
        // the starter earns nothing, and the rest is written off.
        uint256 keeperBefore = keeper.balance;
        vm.prank(bob);
        quotron.vault.buyAuction{value: 0.112 ether}(alice);
        assertEq(quotron.collection.ownerOf(1), bob);
        assertEq(quotron.pool.debtOf(alice), 0);
        assertEq(quotron.pool.totalDebt(), 0);
        assertEq(keeper.balance, keeperBefore);
    }

    function test_auction_expiredTopUpRestartDoesNotAnchorToStaleFloor() public {
        _quotronLiquidatable();
        vm.prank(keeper);
        quotron.vault.startAuction(alice);
        // One NFT auctioned from the 0.7 ETH reference value down to a 0.28 ETH floor.
        assertEq(quotron.vault.auctionOf(alice).floorPrice, 0.28 ether);

        // The auction expires unsold and the borrower then deposits a second NFT. The
        // expired record must not price both NFTs at the old one-NFT floor: the deposit
        // scales the recorded prices to the enlarged position.
        vm.warp(block.timestamp + 3 days + 1);
        _deposit(quotron, InkNftVault.Kind.Quotron, alice, 2);
        assertEq(quotron.vault.positionCount(alice), 2);
        assertEq(quotron.vault.auctionOf(alice).startPrice, 1.4 ether);
        assertEq(quotron.vault.auctionOf(alice).floorPrice, 0.56 ether);

        // The price falls further (reference 0.35 ETH per NFT, 0.7 ETH for the position,
        // threshold 0.28 ETH against ~0.35 ETH of debt), so the position is liquidatable
        // again and the auction restarts. It anchors to the scaled floor, not the stale
        // 0.28 ETH floor that priced a single NFT.
        quotron.oracle.set(0.5 ether, true);
        assertTrue(quotron.vault.isLiquidatable(alice));
        vm.prank(keeper);
        quotron.vault.startAuction(alice);
        assertEq(quotron.vault.auctionPrice(alice), 0.56 ether);
        assertEq(quotron.vault.auctionOf(alice).floorPrice, 0.224 ether);

        // A buyer at the restart price receives both NFTs and the debt is settled.
        vm.prank(bob);
        quotron.vault.buyAuction{value: 0.56 ether}(alice);
        assertEq(quotron.collection.ownerOf(1), bob);
        assertEq(quotron.collection.ownerOf(2), bob);
        assertEq(quotron.pool.debtOf(alice), 0);
    }

    function test_auction_topUpDuringAuctionScalesPricePerNft() public {
        _quotronLiquidatable();
        // Deeper crash before the auction starts: reference 0.35 ETH, threshold 0.14 ETH
        // against 0.35 ETH of debt, so one top-up cannot restore health on its own.
        quotron.oracle.set(0.5 ether, true);
        vm.prank(keeper);
        quotron.vault.startAuction(alice);
        assertEq(quotron.vault.auctionPrice(alice), 0.35 ether);

        vm.warp(block.timestamp + 1.5 days);
        assertEq(quotron.vault.auctionPrice(alice), 0.245 ether);

        // Topping up mid-auction is allowed and scales the whole-position price, keeping
        // the per-NFT price the market already saw instead of selling both NFTs at the
        // one-NFT price (or resetting the auction to the full reference value).
        _deposit(quotron, InkNftVault.Kind.Quotron, alice, 2);
        assertEq(quotron.vault.auctionOf(alice).startPrice, 0.7 ether);
        assertEq(quotron.vault.auctionOf(alice).floorPrice, 0.28 ether);
        assertEq(quotron.vault.auctionPrice(alice), 0.49 ether);

        // Still liquidatable (0.7 ETH of collateral, 0.28 ETH threshold, ~0.35 ETH debt),
        // so the sale settles at the scaled price and the buyer receives both NFTs.
        assertTrue(quotron.vault.isLiquidatable(alice));
        vm.prank(bob);
        quotron.vault.buyAuction{value: 0.49 ether}(alice);
        assertEq(quotron.collection.ownerOf(1), bob);
        assertEq(quotron.collection.ownerOf(2), bob);
        assertEq(quotron.pool.debtOf(alice), 0);
    }

    function test_auction_topUpRestoresHealthAndCancels() public {
        _quotronLiquidatable();
        vm.prank(keeper);
        quotron.vault.startAuction(alice);

        // A second NFT takes the position to 1.4 ETH of reference value against 0.35 ETH
        // of debt: healthy again, so the live auction can no longer settle.
        _deposit(quotron, InkNftVault.Kind.Quotron, alice, 2);
        assertFalse(quotron.vault.isLiquidatable(alice));
        vm.prank(bob);
        vm.expectRevert(InkNftVault.NotLiquidatable.selector);
        quotron.vault.buyAuction{value: 1.4 ether}(alice);

        // Anyone can clear the auction, leaving the topped-up position intact.
        quotron.vault.cancelAuction(alice);
        assertEq(quotron.vault.auctionPrice(alice), 0);
        assertEq(quotron.vault.positionCount(alice), 2);
        assertEq(quotron.collection.ownerOf(1), address(quotron.vault));
        assertEq(quotron.collection.ownerOf(2), address(quotron.vault));
    }

    function test_auction_healthyPositionCannotStartOrSettle() public {
        _deposit(quotron, InkNftVault.Kind.Quotron, alice, 1);
        vm.prank(alice);
        quotron.vault.borrow(0.35 ether);
        vm.prank(keeper);
        vm.expectRevert(InkNftVault.NotLiquidatable.selector);
        quotron.vault.startAuction(alice);

        quotron.oracle.set(1 ether, true);
        vm.prank(keeper);
        quotron.vault.startAuction(alice);
        // Price recovers before anyone buys: the sale can no longer settle.
        quotron.oracle.set(2 ether, true);
        vm.prank(bob);
        vm.expectRevert(InkNftVault.NotLiquidatable.selector);
        quotron.vault.buyAuction{value: 1 ether}(alice);
        // And the auction can be cancelled, unlocking the position.
        quotron.vault.cancelAuction(alice);
        assertEq(quotron.vault.auctionPrice(alice), 0);
    }

    function test_auction_buyRefundsExcess() public {
        _quotronLiquidatable();
        vm.prank(keeper);
        quotron.vault.startAuction(alice);
        uint256 bobBefore = bob.balance;
        vm.prank(bob);
        quotron.vault.buyAuction{value: 1 ether}(alice); // price is 0.7 at start
        assertEq(bobBefore - bob.balance, 0.7 ether);
    }

    // ---- Admin bounds ----

    function test_admin_referenceBpsBounds() public {
        vm.startPrank(owner);
        // WIRED and SIPHON reference values are fixed by their conversion rates.
        vm.expectRevert(InkNftVault.InvalidParameter.selector);
        wired.vault.setReferenceBps(9_000);
        vm.expectRevert(InkNftVault.InvalidParameter.selector);
        siphon.vault.setReferenceBps(10_000);
        // QUOTRON haircut is tunable within bounds.
        quotron.vault.setReferenceBps(6_000);
        assertEq(quotron.vault.referenceBps(), 6_000);
        vm.expectRevert(InkNftVault.InvalidParameter.selector);
        quotron.vault.setReferenceBps(9_500);
        vm.expectRevert(InkNftVault.InvalidParameter.selector);
        quotron.vault.setReferenceBps(500);
        vm.stopPrank();
    }

    function test_admin_ltvBounds() public {
        vm.startPrank(owner);
        vm.expectRevert(InkNftVault.InvalidParameter.selector);
        wired.vault.setLtvParams(6_000, 7_000); // above the hard max-LTV bound
        vm.expectRevert(InkNftVault.InvalidParameter.selector);
        wired.vault.setLtvParams(4_000, 4_000); // max must stay below liquidation
        wired.vault.setLtvParams(3_000, 4_500);
        vm.stopPrank();
    }
}
