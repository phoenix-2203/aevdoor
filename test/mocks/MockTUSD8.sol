// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @notice Local stand-in for tUSD8: 6 decimals, open mint, and a USDC-style blocklist so the tests
///         can check what happens when a refund address or target is blocked. TESTS ONLY.
contract MockTUSD8 is ERC20 {
    mapping(address => bool) public blocked;

    error Blocked(address who);

    constructor() ERC20("tUSD8", "tUSD8") {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function setBlocked(address who, bool b) external {
        blocked[who] = b;
    }

    function approve(address spender, uint256 amount) public override returns (bool) {
        if (blocked[msg.sender]) revert Blocked(msg.sender);
        if (blocked[spender]) revert Blocked(spender);
        return super.approve(spender, amount);
    }

    function _update(address from, address to, uint256 value) internal override {
        if (from != address(0) && blocked[from]) revert Blocked(from);
        if (to != address(0) && blocked[to]) revert Blocked(to);
        super._update(from, to, value);
    }
}
