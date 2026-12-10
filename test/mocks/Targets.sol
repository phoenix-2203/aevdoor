// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Aevdoor} from "../../src/Aevdoor.sol";

/// @notice An ordinary savings vault: deposits are credited to a named beneficiary.
contract SavingsVault {
    IERC20 public immutable token;
    mapping(address => uint256) public balanceOf;

    constructor(IERC20 t) {
        token = t;
    }

    function deposit(address beneficiary, uint256 amount) external {
        require(token.transferFrom(msg.sender, address(this), amount), "pull");
        balanceOf[beneficiary] += amount;
    }
}

/// @notice Takes only part of what it is offered.
contract PartialTaker {
    IERC20 public immutable token;
    uint256 public immutable take;

    constructor(IERC20 t, uint256 take_) {
        token = t;
        take = take_;
    }

    function deposit(
        uint256 /*offered*/
    )
        external
    {
        require(token.transferFrom(msg.sender, address(this), take), "pull");
    }
}

/// @notice Always reverts with a reason.
contract Reverter {
    function deposit(uint256) external pure {
        revert("closed");
    }
}

/// @notice Tries to take more than it was approved, including funds already sitting in the factory.
contract Greedy {
    IERC20 public immutable token;

    constructor(IERC20 t) {
        token = t;
    }

    function deposit(uint256 offered) external {
        // Asks for everything the caller holds; only succeeds if the allowance allowed it.
        uint256 all = token.balanceOf(msg.sender);
        if (all > offered) {
            (bool ok,) = address(token).call(abi.encodeCall(IERC20.transferFrom, (msg.sender, address(this), all)));
            require(!ok, "took strays");
        }
        require(token.transferFrom(msg.sender, address(this), offered), "pull");
    }
}

/// @notice Burns all the gas it is given.
contract GasHog {
    function deposit(uint256) external pure {
        while (true) {}
    }
}

/// @notice Tries to re-enter Aevdoor during the delivery.
contract Reenterer {
    Aevdoor public immutable door;
    IERC20 public immutable token;
    Aevdoor.Intent internal other;
    bool public reentryBlocked;

    constructor(Aevdoor d, IERC20 t) {
        door = d;
        token = t;
    }

    function setOther(Aevdoor.Intent calldata i) external {
        other = i;
    }

    function deposit(uint256 amount) external {
        try door.land(other) {
            reentryBlocked = false;
        } catch (bytes memory err) {
            reentryBlocked = bytes4(err) == Aevdoor.Reentrancy.selector;
        }
        require(token.transferFrom(msg.sender, address(this), amount), "pull");
    }
}

/// @notice Accepts nothing: has no receive function, used as a refund address that rejects tQDAY.
contract NoNative {}

/// @notice An escrow that records the caller as the buyer and refunds the buyer. Aevdoor must never
///         target one: the buyer would be Aevdoor. Used to show the refund can't be stolen.
contract BuyerEscrow {
    IERC20 public immutable token;
    mapping(uint256 => address) public buyer;
    mapping(uint256 => uint256) public held;

    constructor(IERC20 t) {
        token = t;
    }

    function deposit(uint256 id, uint256 amount) external {
        token.transferFrom(msg.sender, address(this), amount);
        buyer[id] = msg.sender;
        held[id] += amount;
    }

    function refund(uint256 id) external {
        require(msg.sender == buyer[id], "not buyer");
        uint256 a = held[id];
        held[id] = 0;
        token.transfer(msg.sender, a);
    }
}

/// @notice A shop that mints a ticket to whoever pays. Aevdoor must never target one either.
contract TicketShop {
    IERC20 public immutable token;
    mapping(uint256 => address) public ownerOf;
    uint256 public next;

    constructor(IERC20 t) {
        token = t;
    }

    function buy(uint256 price) external {
        token.transferFrom(msg.sender, address(this), price);
        ownerOf[++next] = msg.sender;
    }

    function transferFrom(address from, address to, uint256 id) external {
        require(msg.sender == ownerOf[id] && from == msg.sender, "not owner");
        ownerOf[id] = to;
    }
}
