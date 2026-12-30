// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";

import {InkAddresses as A} from "../../src/libraries/InkAddresses.sol";
import {IWETH} from "../../src/interfaces/external/IChimeraToken404.sol";
import {IInkVaultOracle} from "../../src/interfaces/IInkVaultOracle.sol";
import {InkVaultPool} from "../../src/InkVaultPool.sol";
import {InkVaultLiquidator} from "../../src/InkVaultLiquidator.sol";
import {SiphonLiquidator} from "../../src/siphon/SiphonLiquidator.sol";
import {InkNftVault} from "../../src/nft/InkNftVault.sol";
import {NftCollections as N, IWiredCollection, IQuotronNftToken} from "../../src/nft/NftCollections.sol";
import {DeployNftLoans} from "../../script/DeployNftLoans.s.sol";
import {MockOracle, MockSafe} from "../mocks/Mocks.sol";

/// @dev Ink mainnet fork tests for the literal-NFT markets, against the real collections,
/// tokens, liquidators and oracles. Owners and NFT states were revalidated on 2026-12-30 at
/// block ~65097543; if an NFT has moved since, `setUp` fails loudly instead of silently
/// testing nothing. The vaults here use a mock oracle so liquidation prices can be moved;
/// the real oracles are read in `test_realOracles_areLiveAndSafe` and wired in by the
/// deploy script test.
contract NftLoansForkTest is Test {
    // Real NFTs and their owners on 2026-12-30.
    uint256 internal constant WIRED_ID = 66; // activated, not staked
    address internal constant WIRED_OWNER = 0x0C58157404F246567cb369026816708f5518D2e8;
    uint256 internal constant QUOTRON_ID = 1; // hardwired
    address internal constant QUOTRON_OWNER = 0xB0f840b7E0Aa17259f5036081d86F6c07d64930d;
    uint256 internal constant SIPHON_ID = 2225; // creature
    address internal constant SIPHON_OWNER = 0xA255075F6BCC051FbAf67e113b605bD9eBD4f297;

    address internal owner = makeAddr("owner");
    address internal guardian = makeAddr("guardian");
    address internal lender = makeAddr("lender");
    address internal keeper = makeAddr("keeper");

    struct Market {
        InkVaultPool pool;
        InkNftVault vault;
        MockOracle oracle;
    }

    Market internal wired;
    Market internal quotron;
    Market internal siphon;

    function setUp() public {
        vm.createSelectFork(vm.envOr("INK_RPC_URL", string("https://rpc-gel.inkonchain.com")));

        // Revalidate the real NFTs this suite impersonates.
        assertEq(IERC721(N.WIRED_COLLECTION).ownerOf(WIRED_ID), WIRED_OWNER, "WIRED NFT moved");
        assertTrue(IWiredCollection(N.WIRED_COLLECTION).permanent(WIRED_ID), "WIRED NFT not activated");
        assertEq(IERC721(N.QUOTRON_COLLECTION).ownerOf(QUOTRON_ID), QUOTRON_OWNER, "QUOTRON NFT moved");
        assertTrue(IQuotronNftToken(N.QUOTRON_TOKEN).isHardwired(QUOTRON_ID), "QUOTRON NFT not hardwired");
        assertEq(IERC721(N.SIPHON_COLLECTION).ownerOf(SIPHON_ID), SIPHON_OWNER, "SIPHON creature moved");

        wired = _deploy(
            InkNftVault.Kind.Wired,
            N.WIRED_COLLECTION,
            N.WIRED_TOKEN,
            N.WIRED_REWARDS,
            4.7 ether,
            InkNftVault.Params(2_500, 4_000, 500, 7_000, 2 ether, 1 ether, 3, 10_000),
            address(new InkVaultLiquidator(owner, owner))
        );
        quotron = _deploy(
            InkNftVault.Kind.Quotron,
            N.QUOTRON_COLLECTION,
            N.QUOTRON_TOKEN,
            address(0),
            2.27 ether,
            InkNftVault.Params(2_500, 4_000, 500, 0, 1 ether, 0.5 ether, 3, 7_000),
            address(0)
        );
        siphon = _deploy(
            InkNftVault.Kind.Siphon,
            N.SIPHON_COLLECTION,
            N.SIPHON_TOKEN,
            address(0),
            0.05 ether,
            InkNftVault.Params(2_500, 4_000, 800, 6_000, 0.35 ether, 0.1 ether, 50, 9_500),
            address(new SiphonLiquidator(owner, owner))
        );

        vm.deal(lender, 100 ether);
        vm.deal(keeper, 10 ether);
    }

    function _deploy(
        InkNftVault.Kind kind,
        address collection,
        address token,
        address rewards,
        uint256 price,
        InkNftVault.Params memory params,
        address liquidator
    ) internal returns (Market memory m) {
        m.oracle = new MockOracle(price, token);
        m.pool = InkVaultPool(
            payable(new ERC1967Proxy(
                    address(new InkVaultPool(A.WETH)), abi.encodeCall(InkVaultPool.initialize, (owner, address(0)))
                ))
        );
        m.vault = InkNftVault(
            payable(new ERC1967Proxy(
                    address(new InkNftVault(kind, collection, token, A.WETH, rewards)),
                    abi.encodeCall(
                        InkNftVault.initialize,
                        (owner, address(m.pool), address(m.oracle), liquidator, guardian, params)
                    )
                ))
        );
        vm.startPrank(owner);
        m.pool.setVault(address(m.vault));
        m.pool.setDepositCap(100 ether);
        m.vault.setDepositPaused(false);
        m.vault.setBorrowPaused(false);
        vm.stopPrank();
        if (liquidator != address(0)) {
            // Both real liquidators expose setVault and are owned by `owner` here.
            vm.prank(owner);
            InkVaultLiquidator(liquidator).setVault(address(m.vault));
        }
        vm.deal(lender, 100 ether);
        vm.prank(lender);
        m.pool.deposit{value: 5 ether}();
    }

    function _push(address collection, address from, address vault, uint256 id) internal {
        vm.prank(from);
        IERC721(collection).safeTransferFrom(from, vault, id);
    }

    // ---- Real oracle wiring ----

    function test_realOracles_areLiveAndSafe() public view {
        address[3] memory oracles = [N.WIRED_ORACLE, N.QUOTRON_ORACLE, N.SIPHON_ORACLE];
        for (uint256 i; i < oracles.length; ++i) {
            (uint256 px, bool safe) = IInkVaultOracle(oracles[i]).price();
            assertGt(px, 0);
            assertTrue(safe, "oracle not safe");
            (uint256 liqPx, bool ready) = IInkVaultOracle(oracles[i]).liquidationPrice();
            assertGt(liqPx, 0);
            assertTrue(ready, "oracle not ready");
        }
    }

    // ---- Full cycles with the real NFTs ----

    function test_wired_depositBorrowRepayWithdrawSameId() public {
        _push(N.WIRED_COLLECTION, WIRED_OWNER, address(wired.vault), WIRED_ID);
        assertEq(wired.vault.registeredOwner(WIRED_ID), WIRED_OWNER);
        // No fungible WIRED moved with the activated NFT.
        assertEq(IWiredTokenBalance(N.WIRED_TOKEN).balanceOf(address(wired.vault)), 0);

        vm.prank(WIRED_OWNER);
        wired.vault.borrow(1 ether); // wallet cap; 25% of the 4.7 ETH reference value is higher
        assertEq(wired.pool.debtOf(WIRED_OWNER), 1 ether);

        vm.deal(WIRED_OWNER, WIRED_OWNER.balance + 1 ether);
        vm.prank(WIRED_OWNER);
        wired.pool.repayFor{value: 1 ether}(WIRED_OWNER);
        assertEq(wired.pool.debtOf(WIRED_OWNER), 0);

        vm.prank(WIRED_OWNER);
        wired.vault.withdrawNft(WIRED_ID, WIRED_OWNER);
        assertEq(IERC721(N.WIRED_COLLECTION).ownerOf(WIRED_ID), WIRED_OWNER);
    }

    function test_quotron_depositBorrowRepayWithdrawSameId() public {
        _push(N.QUOTRON_COLLECTION, QUOTRON_OWNER, address(quotron.vault), QUOTRON_ID);
        assertEq(quotron.vault.registeredOwner(QUOTRON_ID), QUOTRON_OWNER);
        // Reference value carries the 30% haircut: 70% of 2.27 ETH.
        assertEq(quotron.vault.collateralValue(QUOTRON_OWNER), 2.27 ether * 7_000 / 10_000);

        vm.prank(QUOTRON_OWNER);
        quotron.vault.borrow(0.3 ether);
        vm.deal(QUOTRON_OWNER, QUOTRON_OWNER.balance + 1 ether);
        vm.prank(QUOTRON_OWNER);
        quotron.pool.repayFor{value: 0.3 ether}(QUOTRON_OWNER);

        vm.prank(QUOTRON_OWNER);
        quotron.vault.withdrawNft(QUOTRON_ID, QUOTRON_OWNER);
        assertEq(IERC721(N.QUOTRON_COLLECTION).ownerOf(QUOTRON_ID), QUOTRON_OWNER);
    }

    function test_siphon_depositBorrowRepayWithdrawSameId() public {
        _push(N.SIPHON_COLLECTION, SIPHON_OWNER, address(siphon.vault), SIPHON_ID);
        assertEq(siphon.vault.registeredOwner(SIPHON_ID), SIPHON_OWNER);
        assertEq(siphon.vault.collateralValue(SIPHON_OWNER), 0.0475 ether);

        vm.prank(SIPHON_OWNER);
        siphon.vault.borrow(0.01 ether);
        vm.deal(SIPHON_OWNER, SIPHON_OWNER.balance + 1 ether);
        vm.prank(SIPHON_OWNER);
        siphon.pool.repayFor{value: 0.01 ether}(SIPHON_OWNER);

        vm.prank(SIPHON_OWNER);
        siphon.vault.withdrawNft(SIPHON_ID, SIPHON_OWNER);
        assertEq(IERC721(N.SIPHON_COLLECTION).ownerOf(SIPHON_ID), SIPHON_OWNER);
    }

    // ---- Real conversion liquidations ----

    function test_wired_liquidationRedeemsAndSellsForReal() public {
        _push(N.WIRED_COLLECTION, WIRED_OWNER, address(wired.vault), WIRED_ID);
        vm.prank(WIRED_OWNER);
        wired.vault.borrow(1 ether);

        // Move only the mock liquidation price: the redeem and the sale are real. At a
        // 2 ETH reference value the 40% threshold is 0.8 ETH, below the 1 ETH debt, and the
        // 70% sale floor is 1.4 ETH, well under what 1 WIRED really sells for.
        wired.oracle.setLiquidation(2 ether, true);
        assertTrue(wired.vault.isLiquidatable(WIRED_OWNER));

        uint256 keeperBefore = keeper.balance;
        vm.prank(keeper);
        uint256 proceeds = wired.vault.liquidate(WIRED_OWNER, 0);
        assertGt(proceeds, 1.05 ether, "proceeds should cover debt plus reward");
        assertEq(wired.pool.debtOf(WIRED_OWNER), 0);
        assertEq(keeper.balance - keeperBefore, 0.05 ether, "5% keeper reward");
        // The NFT was redeemed: it no longer exists.
        vm.expectRevert();
        IERC721(N.WIRED_COLLECTION).ownerOf(WIRED_ID);
    }

    function test_siphon_liquidationSurfacesAndSellsForReal() public {
        _push(N.SIPHON_COLLECTION, SIPHON_OWNER, address(siphon.vault), SIPHON_ID);
        vm.prank(SIPHON_OWNER);
        siphon.vault.borrow(0.01 ether);

        // Reference value at 0.02 ETH is 0.019 ETH; the 40% threshold is below the debt.
        // The surface (0.95 SIPHON) and the two-hop sale are real.
        siphon.oracle.setLiquidation(0.02 ether, true);
        assertTrue(siphon.vault.isLiquidatable(SIPHON_OWNER));

        uint256 keeperBefore = keeper.balance;
        vm.prank(keeper);
        uint256 proceeds = siphon.vault.liquidate(SIPHON_OWNER, 0);
        assertGt(proceeds, 0.01 ether, "proceeds should cover the debt");
        assertEq(siphon.pool.debtOf(SIPHON_OWNER), 0);
        assertEq(keeper.balance - keeperBefore, 0.01 ether * 800 / 10_000, "8% keeper reward");
        vm.expectRevert();
        IERC721(N.SIPHON_COLLECTION).ownerOf(SIPHON_ID);
    }

    function test_quotron_auctionSellsRealNft() public {
        _push(N.QUOTRON_COLLECTION, QUOTRON_OWNER, address(quotron.vault), QUOTRON_ID);
        vm.prank(QUOTRON_OWNER);
        quotron.vault.borrow(0.3 ether);

        // Reference value at a 1 ETH fungible price is 0.7 ETH; threshold 0.28 < 0.3 debt.
        quotron.oracle.setLiquidation(1 ether, true);
        vm.prank(keeper);
        quotron.vault.startAuction(QUOTRON_OWNER);
        assertEq(quotron.vault.auctionPrice(QUOTRON_OWNER), 0.7 ether);

        address buyer = makeAddr("buyer");
        vm.deal(buyer, 10 ether);
        uint256 keeperBefore = keeper.balance;
        vm.prank(buyer);
        quotron.vault.buyAuction{value: 0.7 ether}(QUOTRON_OWNER);
        assertEq(IERC721(N.QUOTRON_COLLECTION).ownerOf(QUOTRON_ID), buyer);
        assertEq(quotron.pool.debtOf(QUOTRON_OWNER), 0);
        assertEq(keeper.balance - keeperBefore, 0.3 ether * 500 / 10_000, "5% starter reward");
    }

    // ---- Deploy script ----

    function test_deployScript_bornClosedWithSafePending() public {
        MockSafe safe = new MockSafe();
        DeployNftLoans script = new DeployNftLoans();
        DeployNftLoans.Deployed memory d = script.deployAll(address(script), address(safe));

        _assertBornClosed(d.wired, address(safe), 2 ether, 1 ether, 3, 10_000);
        _assertBornClosed(d.quotron, address(safe), 1 ether, 0.5 ether, 3, 7_000);
        _assertBornClosed(d.siphon, address(safe), 0.35 ether, 0.1 ether, 50, 9_500);
        assertTrue(d.wired.liquidator != address(0));
        assertEq(d.quotron.liquidator, address(0));
        assertTrue(d.siphon.liquidator != address(0));
        // Dedicated liquidators point at the new vaults, never at the live fungible vaults.
        assertEq(InkVaultLiquidator(d.wired.liquidator).vault(), address(d.wired.vault));
        assertEq(SiphonLiquidator(payable(d.siphon.liquidator)).vault(), address(d.siphon.vault));
    }

    function _assertBornClosed(
        DeployNftLoans.Market memory m,
        address safe,
        uint256 globalCap,
        uint256 walletCap,
        uint256 maxNfts,
        uint256 referenceBps
    ) internal view {
        assertEq(m.pool.depositCap(), 0, "pool deposit cap");
        assertEq(m.pool.vault(), address(m.vault), "pool vault");
        assertTrue(m.vault.depositPaused(), "deposit paused");
        assertTrue(m.vault.borrowPaused(), "borrow paused");
        assertEq(m.vault.guardian(), safe, "guardian");
        assertEq(m.vault.pendingOwner(), safe, "vault pending owner");
        assertEq(m.pool.pendingOwner(), safe, "pool pending owner");
        assertEq(m.vault.globalDebtCap(), globalCap);
        assertEq(m.vault.walletDebtCap(), walletCap);
        assertEq(m.vault.maxNftsPerWallet(), maxNfts);
        assertEq(m.vault.referenceBps(), referenceBps);
        assertEq(m.vault.maxLtvBps(), 2_500);
        assertEq(m.vault.liquidationLtvBps(), 4_000);
    }
}

interface IWiredTokenBalance {
    function balanceOf(address who) external view returns (uint256);
}
