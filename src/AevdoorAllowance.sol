// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Aevdoor, SafeToken} from "./Aevdoor.sol";

/// @title AevdoorAllowance
/// @notice An AI agent's spending limits, enforced on chain. The owner funds it with tUSD8; the agent's key
///         can only send money to Aevdoor deposit addresses, for contracts the owner allowed, within a
///         per-payment cap and a daily cap, until an expiry, and refunds always come back to the owner.
///         The owner can stop the agent in one call. Every payment is an event: the audit trail.
/// @dev The agent never holds the money. If its key leaks, or a prompt talks it into a bad payment, the most
///      it can move is today's remaining cap, only into allowed contracts, and nothing comes back to it.
///      Anyone may deliver a payment and earn its keeper fee, so the fee is capped too (MAX_FEE_BPS of the
///      payment): otherwise a leaked key could pay a link whose fee is most of the amount and deliver it itself.
contract AevdoorAllowance {
    using SafeToken for address;

    Aevdoor public immutable AEVDOOR;
    address public immutable TOKEN;
    address public immutable owner;

    /// @notice The most of a payment that may go to whoever delivers it: 5%.
    uint256 public constant MAX_FEE_BPS = 500;

    address public agent; // address(0) once revoked
    uint256 public perPayment;
    uint256 public perDay;
    uint64 public expiresAt;
    mapping(address => bool) public allowedTarget;

    uint64 public day; // block.timestamp / 1 days of the last payment
    uint256 public spentToday;

    event Paid(bytes32 indexed intentHash, address indexed target, address depositAddress, uint256 amount, uint256 spentToday);
    event LimitsSet(address agent, uint256 perPayment, uint256 perDay, uint64 expiresAt);
    event TargetSet(address indexed target, bool allowed);
    event Revoked(address agent);
    event Withdrawn(address to, uint256 amount);

    error NotOwner();
    error NotAgent();
    error Expired();
    error TargetNotAllowed(address target);
    error RefundMustGoToOwner(address refundTo);
    error OverPerPayment(uint256 amount, uint256 cap);
    error OverDailyCap(uint256 spentAfter, uint256 cap);
    error AmountOutsideIntent(uint256 amount, uint256 min, uint256 max);
    error IntentExpired();
    error FeeTooHigh(uint256 fee, uint256 max);

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    constructor(
        Aevdoor aevdoor,
        address owner_,
        address agent_,
        uint256 perPayment_,
        uint256 perDay_,
        uint64 expiresAt_,
        address[] memory targets
    ) {
        AEVDOOR = aevdoor;
        TOKEN = aevdoor.TOKEN();
        owner = owner_;
        agent = agent_;
        perPayment = perPayment_;
        perDay = perDay_;
        expiresAt = expiresAt_;
        emit LimitsSet(agent_, perPayment_, perDay_, expiresAt_);
        for (uint256 k; k < targets.length; ++k) {
            allowedTarget[targets[k]] = true;
            emit TargetSet(targets[k], true);
        }
    }

    // ------------------------------------------------------------------ the agent

    /// @notice Pay `amount` to the intent's Aevdoor deposit address, and announce it so a keeper delivers it.
    function pay(Aevdoor.Intent calldata intent, uint256 amount) external returns (address depositAddress) {
        if (msg.sender != agent || agent == address(0)) revert NotAgent();
        if (block.timestamp > expiresAt) revert Expired();
        if (!allowedTarget[intent.target]) revert TargetNotAllowed(intent.target);
        if (intent.refundTo != owner) revert RefundMustGoToOwner(intent.refundTo);
        if (block.timestamp > intent.expiry) revert IntentExpired();
        if (amount < intent.minAmount || amount > intent.maxAmount) {
            revert AmountOutsideIntent(amount, intent.minAmount, intent.maxAmount);
        }
        if (amount > perPayment) revert OverPerPayment(amount, perPayment);
        uint256 maxFee = (amount * MAX_FEE_BPS) / 10_000;
        if (intent.keeperFee > maxFee) revert FeeTooHigh(intent.keeperFee, maxFee);

        uint64 d = uint64(block.timestamp / 1 days);
        uint256 spent = d == day ? spentToday : 0;
        if (spent + amount > perDay) revert OverDailyCap(spent + amount, perDay);
        day = d;
        spentToday = spent + amount;

        depositAddress = AEVDOOR.announce(intent); // also checks the intent the way a landing will
        TOKEN.safeTransfer(depositAddress, amount);
        emit Paid(AEVDOOR.intentHash(intent), intent.target, depositAddress, amount, spentToday);
    }

    /// @notice What the agent can still spend right now (0 if revoked or expired).
    function remaining() external view returns (uint256 thisPayment, uint256 today) {
        if (agent == address(0) || block.timestamp > expiresAt) return (0, 0);
        uint256 spent = uint64(block.timestamp / 1 days) == day ? spentToday : 0;
        today = spent >= perDay ? 0 : perDay - spent;
        thisPayment = today < perPayment ? today : perPayment;
    }

    // ------------------------------------------------------------------ the owner

    /// @notice Stop the agent at once. Set a new agent with setLimits to start again.
    function revoke() external onlyOwner {
        emit Revoked(agent);
        agent = address(0);
    }

    function setLimits(address agent_, uint256 perPayment_, uint256 perDay_, uint64 expiresAt_) external onlyOwner {
        agent = agent_;
        perPayment = perPayment_;
        perDay = perDay_;
        expiresAt = expiresAt_;
        emit LimitsSet(agent_, perPayment_, perDay_, expiresAt_);
    }

    function setTarget(address target, bool allowed) external onlyOwner {
        allowedTarget[target] = allowed;
        emit TargetSet(target, allowed);
    }

    function withdraw(address to, uint256 amount) external onlyOwner {
        TOKEN.safeTransfer(to, amount);
        emit Withdrawn(to, amount);
    }
}
