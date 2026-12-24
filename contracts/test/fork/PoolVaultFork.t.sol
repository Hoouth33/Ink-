// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";

import {InkAddresses as A} from "../../src/libraries/InkAddresses.sol";
import {IChimeraToken404, IWETH} from "../../src/interfaces/external/IChimeraToken404.sol";
import {InkVaultPool} from "../../src/InkVaultPool.sol";
import {InkVaultCollateral} from "../../src/InkVaultCollateral.sol";
import {MockOracle, MockLiquidator} from "../mocks/Mocks.sol";

/// @dev Pool + vault on an Ink mainnet fork with the real WIRED token and WETH; oracle and liquidator mocked.
contract PoolVaultForkTest is Test {
    uint256 constant FORK_BLOCK = 64222598;
    address constant HOLDER = 0x0cC7CEdb0935ceaB0B4A6B38eE7dcfd403b19A7b; // EOA with ~7 WIRED
    IChimeraToken404 constant WIRED = IChimeraToken404(A.WIRED);
    IWETH constant WETH = IWETH(A.WETH);

    address owner = makeAddr("owner");
    address lender = makeAddr("lender");
    address keeper = makeAddr("keeper");

    InkVaultPool pool;
    InkVaultCollateral vault;
    MockOracle oracle;
    MockLiquidator liquidator;

    function setUp() public {
        vm.createSelectFork(vm.envOr("INK_RPC_URL", string("https://rpc-gel.inkonchain.com")), FORK_BLOCK);

        oracle = new MockOracle(2.35e18, A.WIRED);
        liquidator = new MockLiquidator(A.WIRED, A.WETH);

        InkVaultPool poolImpl = new InkVaultPool(A.WETH);
        pool = InkVaultPool(
            payable(new ERC1967Proxy(address(poolImpl), abi.encodeCall(InkVaultPool.initialize, (owner, address(0)))))
        );
        InkVaultCollateral vaultImpl = new InkVaultCollateral(A.WIRED, A.WETH);
        vault = InkVaultCollateral(
            payable(new ERC1967Proxy(
                    address(vaultImpl),
                    abi.encodeCall(
                        InkVaultCollateral.initialize, (owner, address(pool), address(oracle), address(liquidator))
                    )
                ))
        );
        vm.prank(owner);
        pool.setVault(address(vault));
        liquidator.setVault(address(vault));
        address[] memory wl = new address[](1);
        wl[0] = HOLDER;
        vm.prank(owner);
        vault.setWhitelisted(wl, true);

        // Fund the mock liquidator with real WETH.
        vm.deal(address(this), 50 ether);
        WETH.deposit{value: 50 ether}();
        WETH.transfer(address(liquidator), 50 ether);

        vm.deal(lender, 10 ether);
        vm.prank(lender);
        pool.deposit{value: 10 ether}();

        vm.prank(HOLDER);
        WIRED.approve(address(vault), type(uint256).max);
    }

    function test_vaultSkipsNFTs() public view {
        assertTrue(WIRED.skipNFT(address(vault)));
        assertTrue(WIRED.skipNFT(address(liquidator)));
    }

    function test_fullCycle_depositBorrowRepayWithdraw() public {
        uint256 wiredBefore = WIRED.balanceOf(HOLDER);
        uint256 ethBefore = HOLDER.balance;

        vm.startPrank(HOLDER);
        vault.depositCollateral(2e18);
        assertEq(WIRED.balanceOf(address(vault)), 2e18);
        assertEq(WIRED.darkIds(address(vault)).length, 0);
        assertEq(vault.collateralOf(HOLDER), 2e18);

        vault.borrow(0.7 ether);
        assertEq(HOLDER.balance, ethBefore + 0.7 ether);
        vm.stopPrank();

        vm.warp(block.timestamp + 30 days);
        uint256 debt = pool.debtOf(HOLDER);
        assertGt(debt, 0.7 ether);

        vm.deal(HOLDER, HOLDER.balance + 1 ether);
        vm.startPrank(HOLDER);
        pool.repayFor{value: debt + 0.1 ether}(HOLDER);
        assertEq(pool.debtOf(HOLDER), 0);
        vault.withdrawCollateral(2e18, HOLDER);
        vm.stopPrank();

        assertEq(WIRED.balanceOf(HOLDER), wiredBefore);
        assertEq(WIRED.balanceOf(address(vault)), 0);
        assertGt(pool.reserves(), 0);

        // Lender exits with interest (net of the reserve).
        uint256 shares = pool.sharesOf(lender);
        vm.prank(lender);
        uint256 out = pool.withdraw(shares, payable(lender));
        assertGt(out, 10 ether);
    }

    function test_liquidation_realTokens() public {
        vm.startPrank(HOLDER);
        vault.depositCollateral(2e18);
        vault.borrow(0.7 ether);
        vm.stopPrank();

        oracle.set(0.6e18, false); // unsafe, but liquidation still runs
        liquidator.setRate(0.6e18);
        assertTrue(vault.isLiquidatable(HOLDER));
        uint256 debt = pool.debtOf(HOLDER);
        uint256 holderEth = HOLDER.balance;

        vm.prank(keeper);
        vault.liquidate(HOLDER, 1.2 ether);

        uint256 reward = debt * 500 / 10_000;
        assertEq(keeper.balance, reward);
        assertEq(HOLDER.balance, holderEth + 1.2 ether - debt - reward);
        assertEq(pool.debtOf(HOLDER), 0);
        assertEq(vault.collateralOf(HOLDER), 0);
        assertEq(WIRED.balanceOf(address(vault)), 0);
        assertEq(WETH.balanceOf(address(vault)), 0);
        assertEq(WETH.balanceOf(address(pool)), pool.heldWeth());
    }

    function test_liquidation_badDebt_realTokens() public {
        vm.prank(owner);
        vault.setMinSaleBps(0); // outcomes below the sale floor
        vm.startPrank(HOLDER);
        vault.depositCollateral(1e18);
        vault.borrow(0.7 ether);
        vm.stopPrank();

        oracle.set(1e18, true);
        liquidator.setFixedOut(0.5 ether);
        uint256 assetsBefore = pool.totalAssets();
        vm.prank(keeper);
        vault.liquidate(HOLDER, 0);

        uint256 repaid = uint256(0.5 ether) * 10_000 / 10_500;
        assertEq(keeper.balance, 0.5 ether - repaid);
        assertEq(pool.debtOf(HOLDER), 0);
        assertEq(pool.totalDebt(), 0);
        assertApproxEqAbs(pool.totalAssets(), assetsBefore - (0.7 ether - repaid), 1);
    }
}
