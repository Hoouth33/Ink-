// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @dev Fungible side of a mock 404-style asset, with the three conversion surfaces the NFT
/// vault uses: WIRED `redeem`/`setSkipNFT`, QUOTRON `isHardwired`, and plain ERC20 transfers.
contract MockNftToken is ERC20 {
    MockNftCollection public collection;
    mapping(address => bool) public skipNFT;
    mapping(uint256 => bool) public hardwired;

    constructor() ERC20("Mock", "MOCK") {}

    function setCollection(MockNftCollection collection_) external {
        collection = collection_;
    }

    function setSkipNFT(bool skip) external {
        skipNFT[msg.sender] = skip;
    }

    function setHardwired(uint256 id, bool value) external {
        hardwired[id] = value;
    }

    function isHardwired(uint256 id) external view returns (bool) {
        return hardwired[id];
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    /// @dev WIRED redeem: burn an NFT the caller owns, credit exactly 1 token.
    function redeem(uint256 id) external returns (uint256) {
        require(collection.ownerOf(id) == msg.sender, "not owner");
        collection.burn(id);
        _mint(msg.sender, 1e18);
        return 1e18;
    }
}

/// @dev WIRED rewards ledger: credits are paid out in native ETH.
contract MockRewards {
    mapping(address => uint256) public credit;

    receive() external payable {}

    function addCredit(address who, uint256 amount) external {
        credit[who] += amount;
    }

    function claimCredit() external returns (uint256 amount) {
        amount = credit[msg.sender];
        credit[msg.sender] = 0;
        if (amount > 0) {
            (bool ok,) = payable(msg.sender).call{value: amount}("");
            require(ok, "pay");
        }
    }
}

/// @dev NFT collection with the WIRED (`permanent`, rewards) and SIPHON (`surface`) surfaces.
contract MockNftCollection is ERC721 {
    MockNftToken public token;
    MockRewards public rewards;
    mapping(uint256 => bool) public permanent;
    mapping(uint256 => uint256) public pendingRewards;

    constructor(MockNftToken token_, MockRewards rewards_) ERC721("Mock NFT", "MNFT") {
        token = token_;
        rewards = rewards_;
    }

    function mint(address to, uint256 id, bool permanent_) external {
        permanent[id] = permanent_;
        _mint(to, id);
    }

    function setPendingRewards(uint256 id, uint256 amount) external {
        pendingRewards[id] = amount;
    }

    function burn(uint256 id) external {
        _burn(id);
    }

    /// @dev WIRED: credit the NFT's pending rewards to its current owner.
    function claimRewards(uint256 id) external returns (uint256 amount) {
        amount = pendingRewards[id];
        pendingRewards[id] = 0;
        if (amount > 0) rewards.addCredit(ownerOf(id), amount);
    }

    /// @dev SIPHON surface: burn the caller's creatures, credit `changeOut` token to `to`.
    /// Like the real contract, the plain conversion requires the exact 0.95-per-id amount.
    function surface(uint256[] calldata ids, uint256 changeOut, address to, bytes calldata data) external {
        require(data.length == 0, "data");
        require(changeOut == 0.95e18 * ids.length, "changeOut");
        for (uint256 i; i < ids.length; ++i) {
            require(ownerOf(ids[i]) == msg.sender, "not owner");
            _burn(ids[i]);
        }
        token.mint(to, changeOut);
    }
}
