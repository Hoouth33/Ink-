// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @notice Ink mainnet addresses and minimal interfaces for the three NFT collections Inkpawn
/// takes as literal NFT collateral. Verified on-chain on 2026-12-30 (see docs/NFT_LOANS.md).
/// @dev None of these contracts is ours. The WIRED and QUOTRON collections sit behind a Limit
/// Break transfer validator that blocks approve-and-pull transfers: the caller of a transfer
/// must be the current owner. That is why deposits are pushes (`safeTransferFrom` from the
/// borrower) and every transfer out of the vault is a push by the vault itself.
library NftCollections {
    // WIRED: activated ("permanent") NFTs. `token.redeem(id)` burns the NFT and credits
    // exactly 1 WIRED to its owner. Pending WETH rewards follow the NFT.
    address internal constant WIRED_COLLECTION = 0x7c701C0148E0e965065AA05E008AC9341E6eFC6c;
    address internal constant WIRED_TOKEN = 0xC7d264d906B488ef6660005af5450c979F58006c;
    address internal constant WIRED_ORACLE = 0x2E0eB27AafC9896fa968a21b616fC8d421317734;
    /// @notice Rewards credit ledger for activated WIRED NFTs. `claimRewards(id)` on the
    /// collection credits the NFT's owner here; `claimCredit()` pays the credit out.
    address internal constant WIRED_REWARDS = 0xB1Af7b828F3E00a4C5855720Ec60e643f6E36540;

    // QUOTRON: "hardwired" NFTs. There is no unwrap or redeem: hardwiring is irreversible, so
    // a liquidation can only sell the NFT itself (Dutch auction in the vault).
    address internal constant QUOTRON_COLLECTION = 0x69b56842c64bBEAa58A7B7659761059E34147Be1;
    address internal constant QUOTRON_TOKEN = 0xfe858a0Dd13DB45Cc11E89902B44e139865e2012;
    address internal constant QUOTRON_ORACLE = 0x3C73675e2C5Cbe9681B71699302Fd1865fea191d;

    // SIPHON creatures. `collection.surface(ids, changeOut, to, data)` burns creatures and
    // credits 0.95 SIPHON per creature (the 5% conversion burn) when `changeOut` is exactly
    // 0.95e18 per id and `data` is empty.
    address internal constant SIPHON_COLLECTION = 0x14ecc39161A4AC8B33c32952E37629CeE2B8eE19;
    address internal constant SIPHON_TOKEN = 0xECFEF29306BFC7b8d4cE714A289a54f251e06338;
    address internal constant SIPHON_ORACLE = 0x436b559C09D62E663879d1Fcf526e195261d4A44;
}

/// @notice The ERC721 side of WIRED.
interface IWiredCollection {
    /// @notice True for activated NFTs, false for dark (fungible-backed) ones.
    function permanent(uint256 id) external view returns (bool);
    /// @notice Pending rewards accrued to an activated NFT. They follow the NFT on transfer.
    function pendingRewards(uint256 id) external view returns (uint256);
    /// @notice Credit the NFT's pending rewards to its current owner in the rewards ledger.
    function claimRewards(uint256 id) external returns (uint256);
}

/// @notice The ERC20 side of WIRED, as far as the NFT vault needs it.
interface IWiredToken {
    function balanceOf(address who) external view returns (uint256);
    function transfer(address to, uint256 amount) external returns (bool);
    function setSkipNFT(bool skip) external;
    function skipNFT(address who) external view returns (bool);
    /// @notice Burn an activated NFT owned by the caller and credit exactly 1 WIRED.
    /// Reverts while the NFT is staked for rewards.
    function redeem(uint256 id) external returns (uint256);
}

/// @notice WIRED rewards credit ledger.
interface IWiredRewards {
    /// @notice Pay out the caller's credited rewards. Returns the amount paid.
    function claimCredit() external returns (uint256);
}

/// @notice The ERC20 side of QUOTRON, as far as the NFT vault needs it.
interface IQuotronNftToken {
    /// @notice True for hardwired NFTs, false for fungible-backed ones.
    function isHardwired(uint256 id) external view returns (bool);
}

/// @notice The SIPHON creature collection.
interface ISiphonCollection {
    /// @notice Burn `ids` owned by the caller and credit `changeOut` SIPHON to `to`.
    /// With `changeOut == 0.95e18 * ids.length` and empty `data` this is the plain
    /// creature-to-coin conversion (5% burn), with no swap attached.
    function surface(uint256[] calldata ids, uint256 changeOut, address to, bytes calldata data) external;
}
