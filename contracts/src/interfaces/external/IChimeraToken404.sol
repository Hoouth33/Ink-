// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @notice ERC20 side of a Chimera 404 asset (WIRED). Source: ChimeraAssets.sol, ChimeraToken404.
/// Holding >= 1 unit auto-mints "dark" NFTs unless the holder opted out with setSkipNFT(true).
/// Any contract holding WIRED MUST call setSkipNFT(true) first, or transfers into it mint NFTs
/// (gas, reveal-oracle calls, SYNC_LIMIT of 64 per transfer).
interface IChimeraToken404 {
    function balanceOf(address who) external view returns (uint256);
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function approve(address spender, uint256 amount) external returns (bool);
    function decimals() external view returns (uint8);
    function totalSupply() external view returns (uint256);

    function unit() external view returns (uint256);
    function skipNFT(address who) external view returns (bool);
    function setSkipNFT(bool skip) external;
    function darkIds(address who) external view returns (uint256[] memory);
}

interface IWETH {
    function deposit() external payable;
    function withdraw(uint256 amount) external;
    function balanceOf(address who) external view returns (uint256);
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function approve(address spender, uint256 amount) external returns (bool);
}
