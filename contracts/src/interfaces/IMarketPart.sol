// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @notice Says which token a replaceable part was made for, so that parts of two markets cannot be mixed up.
interface IMarketPart {
    function collateralToken() external view returns (address);
}
