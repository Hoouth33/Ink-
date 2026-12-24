// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";

import {InkVaultPool} from "../src/InkVaultPool.sol";
import {InkVaultCollateral} from "../src/InkVaultCollateral.sol";
import {MockWETH, MockWIRED, MockOracle, MockLiquidator} from "./mocks/Mocks.sol";

/// @dev Deploys the full stack (pool + vault behind UUPS proxies) with mocks.
abstract contract BaseTest is Test {
    uint256 internal constant PRICE = 2.4e18; // WETH per WIRED

    address internal owner = makeAddr("owner");
    address internal lender = makeAddr("lender");
    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");
    address internal carol = makeAddr("carol");
    address internal keeper = makeAddr("keeper");

    MockWETH internal weth;
    MockWIRED internal wired;
    MockOracle internal oracle;
    MockLiquidator internal liquidator;
    InkVaultPool internal pool;
    InkVaultCollateral internal vault;

    function setUp() public virtual {
        vm.warp(1_800_000_000);
        weth = new MockWETH();
        wired = new MockWIRED();
        oracle = new MockOracle(PRICE, address(wired));
        liquidator = new MockLiquidator(address(wired), address(weth));

        pool = deployPool(owner, address(0));
        vault = deployVault(owner, address(pool));
        vm.startPrank(owner);
        pool.setVault(address(vault));
        pool.setDepositCap(type(uint256).max); // tests size deposits freely; the cap has its own tests
        vm.stopPrank();
        liquidator.setVault(address(vault));

        // Fund the liquidator with WETH to pay out sales.
        vm.deal(address(this), 1_000 ether);
        weth.deposit{value: 500 ether}();
        weth.transfer(address(liquidator), 500 ether);

        address[] memory wl = new address[](3);
        wl[0] = alice;
        wl[1] = bob;
        wl[2] = carol;
        vm.prank(owner);
        vault.setWhitelisted(wl, true);

        vm.deal(lender, 1_000 ether);
        for (uint256 i; i < wl.length; ++i) {
            wired.mint(wl[i], 100e18);
            vm.prank(wl[i]);
            wired.approve(address(vault), type(uint256).max);
            vm.deal(wl[i], 10 ether);
        }
    }

    function deployPool(address owner_, address vault_) internal returns (InkVaultPool) {
        InkVaultPool impl = new InkVaultPool(address(weth));
        return InkVaultPool(
            payable(new ERC1967Proxy(address(impl), abi.encodeCall(InkVaultPool.initialize, (owner_, vault_))))
        );
    }

    function deployVault(address owner_, address pool_) internal returns (InkVaultCollateral) {
        InkVaultCollateral impl = new InkVaultCollateral(address(wired), address(weth));
        return InkVaultCollateral(
            payable(new ERC1967Proxy(
                    address(impl),
                    abi.encodeCall(InkVaultCollateral.initialize, (owner_, pool_, address(oracle), address(liquidator)))
                ))
        );
    }

    function lend(uint256 amount) internal returns (uint256 shares) {
        vm.prank(lender);
        shares = pool.deposit{value: amount}();
    }

    function depositAndBorrow(address who, uint256 coll, uint256 amount) internal {
        vm.startPrank(who);
        vault.depositCollateral(coll);
        vault.borrow(amount);
        vm.stopPrank();
    }
}
