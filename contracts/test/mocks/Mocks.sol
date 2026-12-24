// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IInkVaultOracle} from "../../src/interfaces/IInkVaultOracle.sol";
import {IInkVaultLiquidator} from "../../src/interfaces/IInkVaultLiquidator.sol";
import {IChimeraToken404, IWETH} from "../../src/interfaces/external/IChimeraToken404.sol";

/// @dev WETH9-like.
contract MockWETH {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    receive() external payable {
        deposit();
    }

    function deposit() public payable {
        balanceOf[msg.sender] += msg.value;
    }

    function withdraw(uint256 amount) external {
        require(balanceOf[msg.sender] >= amount, "WETH: balance");
        balanceOf[msg.sender] -= amount;
        (bool ok,) = msg.sender.call{value: amount}("");
        require(ok, "WETH: send");
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        return transferFrom(msg.sender, to, amount);
    }

    function transferFrom(address from, address to, uint256 amount) public returns (bool) {
        require(balanceOf[from] >= amount, "WETH: balance");
        if (from != msg.sender && allowance[from][msg.sender] != type(uint256).max) {
            require(allowance[from][msg.sender] >= amount, "WETH: allowance");
            allowance[from][msg.sender] -= amount;
        }
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        return true;
    }
}

/// @dev Plain ERC20 standing in for the WIRED ERC20 side, with the skipNFT flag.
contract MockWIRED {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    mapping(address => bool) public skipNFT;
    uint256 public totalSupply;

    function decimals() external pure returns (uint8) {
        return 18;
    }

    function setSkipNFT(bool skip) external {
        skipNFT[msg.sender] = skip;
    }

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
        totalSupply += amount;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        return transferFrom(msg.sender, to, amount);
    }

    function transferFrom(address from, address to, uint256 amount) public returns (bool) {
        require(balanceOf[from] >= amount, "WIRED: balance");
        if (from != msg.sender && allowance[from][msg.sender] != type(uint256).max) {
            require(allowance[from][msg.sender] >= amount, "WIRED: allowance");
            allowance[from][msg.sender] -= amount;
        }
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        return true;
    }
}

contract MockOracle is IInkVaultOracle {
    address public collateralToken;

    uint256 public px;
    bool public isSafe = true;
    bool public pokeReverts;
    /// @dev Zero = liquidations use `px`.
    uint256 public liqPx;
    bool public liqReady = true;
    uint256 public pokes;

    constructor(uint256 px_, address token) {
        px = px_;
        collateralToken = token;
    }

    function set(uint256 px_, bool safe_) external {
        px = px_;
        isSafe = safe_;
    }

    function setLiquidation(uint256 px_, bool ready_) external {
        liqPx = px_;
        liqReady = ready_;
    }

    function liquidationPrice() external view returns (uint256, bool) {
        return (liqPx == 0 ? px : liqPx, liqReady);
    }

    function setPokeReverts(bool r) external {
        pokeReverts = r;
    }

    function price() external view returns (uint256, bool) {
        return (px, isSafe);
    }

    function spotPrice() external view returns (uint256) {
        return px;
    }

    function twapPrice() external view returns (uint256) {
        return px;
    }

    function poke() external {
        require(!pokeReverts, "poke");
        pokes++;
    }

    function lastObservation() external view returns (uint256) {
        return block.timestamp;
    }

    function twapWindow() external pure returns (uint256) {
        return 30 minutes;
    }

    function maxDeviationBps() external pure returns (uint256) {
        return 1500;
    }

    function maxStaleness() external pure returns (uint256) {
        return 1 hours;
    }
}

/// @dev Sells WIRED at a fixed rate (WETH wei per 1e18 WIRED) out of a pre-funded WETH balance.
contract MockLiquidator is IInkVaultLiquidator {
    IChimeraToken404 public immutable wired;
    IWETH public immutable weth;
    address public vault;
    uint256 public rate;
    /// @dev If nonzero, return this exact amount of WETH instead of amountIn * rate.
    uint256 public fixedOut;

    function collateralToken() external view returns (address) {
        return address(wired);
    }

    constructor(address wired_, address weth_) {
        wired = IChimeraToken404(wired_);
        weth = IWETH(weth_);
        wired.setSkipNFT(true);
    }

    function setVault(address v) external {
        vault = v;
    }

    function setRate(uint256 r) external {
        rate = r;
        fixedOut = 0;
    }

    function setFixedOut(uint256 out) external {
        fixedOut = out;
    }

    function sellCollateral(uint256 amountIn, uint256 minWethOut, address recipient)
        external
        returns (uint256 wethOut)
    {
        require(msg.sender == vault, "only vault");
        require(wired.balanceOf(address(this)) >= amountIn, "not received");
        wethOut = fixedOut != 0 ? fixedOut : amountIn * rate / 1e18;
        require(wethOut >= minWethOut, "slippage");
        // Burn the WIRED by parking it at a dead address.
        wired.transfer(address(0xdead), amountIn);
        weth.transfer(recipient, wethOut);
        emit Sold(amountIn, wethOut, recipient);
    }

    function quoteSell(uint256 amountIn) external view returns (uint256) {
        return fixedOut != 0 ? fixedOut : amountIn * rate / 1e18;
    }
}

/// @dev A borrower contract that rejects native ETH.
contract EthRejecter {
    receive() external payable {
        revert("no eth");
    }

    function call(address target, bytes calldata data) external payable returns (bytes memory) {
        (bool ok, bytes memory ret) = target.call{value: msg.value}(data);
        require(ok, "call failed");
        return ret;
    }
}

/// @dev Just enough of a 2-of-3 Safe for the deploy script's check. Used by script/keeper/e2e.mjs.
contract MockSafe {
    function getThreshold() external pure returns (uint256) {
        return 2;
    }

    function getOwners() external pure returns (address[] memory) {
        return new address[](3);
    }
}
