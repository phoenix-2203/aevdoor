// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// @notice The parts of an ERC-20 (tUSD8) that Aevdoor uses.
interface IERC20Min {
    function balanceOf(address who) external view returns (uint256);
    function transfer(address to, uint256 amount) external returns (bool);
    function approve(address spender, uint256 amount) external returns (bool);
}

/// @notice The only thing a lander needs from its factory.
interface IAevdoorToken {
    function TOKEN() external view returns (address);
}

/// @dev Low-level ERC-20 calls that accept tokens returning `true`, nothing, or reverting.
library SafeToken {
    error TokenCallFailed(address token, bytes4 selector);

    function safeTransfer(address token, address to, uint256 amount) internal {
        _call(token, abi.encodeWithSelector(IERC20Min.transfer.selector, to, amount));
    }

    function safeApprove(address token, address spender, uint256 amount) internal {
        _call(token, abi.encodeWithSelector(IERC20Min.approve.selector, spender, amount));
    }

    function _call(address token, bytes memory data) private {
        (bool ok, bytes memory ret) = token.call(data);
        if (!ok || (ret.length != 0 && (ret.length != 32 || abi.decode(ret, (uint256)) != 1))) {
            revert TokenCallFailed(token, bytes4(data));
        }
    }
}

/// @title AevdoorLander
/// @notice Deployed at an intent's CREATE2 address for the length of one landing or cancel.
/// @dev Its constructor hands the address's whole token balance to the factory, then self-destructs
///      (which also forwards any stray tQDAY). Aevum runs Shanghai rules, where SELFDESTRUCT removes
///      the account at the end of the transaction, so the address is empty again afterwards and can
///      receive, and be landed, any number of times. One landing per address per transaction.
contract AevdoorLander {
    constructor() {
        address token = IAevdoorToken(msg.sender).TOKEN();
        uint256 bal = IERC20Min(token).balanceOf(address(this));
        if (bal != 0) SafeToken.safeTransfer(token, msg.sender, bal);
        selfdestruct(payable(msg.sender));
    }
}

/// @title Aevdoor
/// @notice Deposit addresses that call a contract when money arrives, on QDay's Aevum.
///
/// An intent says: "deposit whatever tUSD8 arrives at this address into `target`, by calling it with
/// `callData` (the amount written in at `amountOffset`). If that's impossible, or the intent has
/// expired, send it to `refundTo`." The address is a pure function of the intent and this factory,
/// so it can be handed out before anything is deployed, and anyone can recompute it to check what
/// paying it will do.
///
/// Anyone may `land` an intent. The caller earns the intent's flat `keeperFee`, paid from the
/// deposit; `refundTo` landing its own deposit pays no fee. `refundTo` can `cancel` at any time and
/// take back whatever is waiting, with no fee.
///
/// Trust model: the payer trusts whoever gave them the intent, exactly as with any invoice or payment
/// link. Aevdoor keeps no balances between transactions, and a landing only ever spends what that
/// landing swept in.
///
/// Caller rights: every target sees this factory as `msg.sender`, for every intent. So a target must
/// settle to a party fixed in advance (a merchant, an invoice's payee) and give the caller nothing it
/// could use later: no NFT or ticket minted to the caller, no escrow buyer role, no deposit credited
/// to the caller. Anything a target gives this factory can be taken by whoever writes an intent to take
/// it. Aevdoor refuses the one case it can see, a target sending tUSD8 back to it during a landing
/// (that landing reverts), and the SDK, pay page and agent only offer reviewed targets.
contract Aevdoor is IAevdoorToken {
    using SafeToken for address;

    /// @notice `amountOffset` value meaning "don't write the amount into the call data".
    uint32 public constant NO_AMOUNT = type(uint32).max;

    /// @notice Gas kept back from the target call so the refund path can always finish.
    uint256 internal constant GAS_RESERVE = 100_000;

    /// @notice Least gas the target call is ever given. Below this, `land` reverts instead.
    uint256 internal constant MIN_TARGET_GAS = 100_000;

    /// @notice Most revert data kept from a failed target call (no return-data bombs).
    uint256 internal constant MAX_REVERT_DATA = 256;

    /// @notice The stablecoin this factory handles (tUSD8 on Aevum testnet).
    address public immutable TOKEN;

    /// @notice keccak256 of the lander's creation code, part of every deposit address.
    bytes32 public immutable LANDER_CODE_HASH;

    struct Intent {
        address target; // contract to pay into; it must pull the funds with transferFrom
        bytes callData; // the call to make on target
        uint32 amountOffset; // byte offset in callData of a uint256 amount, or NO_AMOUNT
        address refundTo; // gets the money back on bounce or cancel; must not be an exchange address
        uint256 minAmount; // landing waits until at least this much has arrived (token units)
        uint256 maxAmount; // most a landing delivers plus its fee; anything above goes back (>= minAmount)
        uint256 keeperFee; // flat fee for whoever lands it (token units); must be below minAmount
        uint64 expiry; // after this unix time, anything that arrives goes back to refundTo
        bytes32 ref; // your reference (order or invoice id), emitted with every outcome
    }

    enum BounceReason {
        Expired,
        CallFailed,
        Cancelled
    }

    /// @notice Lets keepers and indexers find intents from logs alone. Writes no storage.
    event Announced(bytes32 indexed intentHash, address indexed depositAddress, Intent intent);

    event Landed(
        bytes32 indexed intentHash,
        bytes32 indexed ref,
        address indexed target,
        address depositAddress,
        uint256 arrived,
        uint256 delivered,
        uint256 refunded,
        uint256 keeperFee
    );

    event Bounced(
        bytes32 indexed intentHash,
        bytes32 indexed ref,
        address indexed refundTo,
        address depositAddress,
        BounceReason reason,
        uint256 arrived,
        uint256 refunded,
        uint256 keeperFee,
        bytes revertData
    );

    error InvalidIntent(string why);
    error NothingToLand();
    error BelowMinimum(uint256 arrived, uint256 minAmount);
    error NotRefundTo();
    error InsufficientGas();
    error UnexpectedInflow(uint256 extra);
    error Reentrancy();

    uint256 private _lock = 1;

    constructor(address token) {
        if (token == address(0) || token.code.length == 0) revert InvalidIntent("token");
        TOKEN = token;
        LANDER_CODE_HASH = keccak256(type(AevdoorLander).creationCode);
    }

    modifier nonReentrant() {
        if (_lock != 1) revert Reentrancy();
        _lock = 2;
        _;
        _lock = 1;
    }

    // ------------------------------------------------------------------ views

    function intentHash(Intent calldata intent) public pure returns (bytes32) {
        return keccak256(abi.encode(intent));
    }

    /// @notice The deposit address for an intent.
    function addressOf(Intent calldata intent) public view returns (address) {
        return _addressOf(intentHash(intent));
    }

    /// @notice What a landing would do right now, without doing it.
    /// @return waiting tUSD8 sitting at the deposit address
    /// @return expired whether the intent has expired (a landing would refund)
    /// @return ready whether `land` would succeed (something waiting, and at least the minimum or expired)
    function status(Intent calldata intent) external view returns (uint256 waiting, bool expired, bool ready) {
        address a = addressOf(intent);
        waiting = IERC20Min(TOKEN).balanceOf(a);
        expired = block.timestamp > intent.expiry;
        ready = (waiting != 0 || a.balance != 0) && (expired || waiting >= intent.minAmount);
    }

    // ------------------------------------------------------------------ discovery

    /// @notice Publish an intent so any keeper can find and land it. Optional: landing works either way.
    function announce(Intent calldata intent) external returns (address depositAddress) {
        bytes32 h = intentHash(intent);
        depositAddress = _addressOf(h);
        _validate(intent, depositAddress);
        emit Announced(h, depositAddress, intent);
    }

    // ------------------------------------------------------------------ landing

    struct Landing {
        bytes32 h;
        address depositAddress;
        uint256 tokenBefore; // factory balance before this landing; never spent by it
        uint256 arrived;
        uint256 nativeArrived;
        uint256 fee;
        uint256 delivered;
        uint256 refunded;
        bool expired;
        bool landed;
        bytes revertData;
    }

    /// @notice Deliver whatever waits at the intent's address into its target, or refund it.
    /// @return landed true if the target call succeeded, false if the money went back to refundTo
    function land(Intent calldata intent) external nonReentrant returns (bool landed) {
        Landing memory l;
        l.h = intentHash(intent);
        l.depositAddress = _addressOf(l.h);
        _validate(intent, l.depositAddress);

        _sweep(l);
        if (l.arrived == 0) revert NothingToLand(); // only stray tQDAY: refundTo can cancel to recover it
        l.expired = block.timestamp > intent.expiry;
        if (!l.expired && l.arrived < intent.minAmount) revert BelowMinimum(l.arrived, intent.minAmount);

        if (msg.sender != intent.refundTo) l.fee = intent.keeperFee < l.arrived ? intent.keeperFee : l.arrived;
        if (!l.expired) _deliver(intent, l);

        // A target may only take tUSD8, never send any to this factory: tokens it sent here would be
        // counted as this landing's and go to this intent's refundTo, whoever wrote the intent.
        uint256 nowBal = IERC20Min(TOKEN).balanceOf(address(this));
        if (nowBal > l.tokenBefore + l.arrived) revert UnexpectedInflow(nowBal - l.tokenBefore - l.arrived);

        // Everything this landing brought in that the target didn't take, minus the fee, goes back.
        uint256 owed = nowBal - l.tokenBefore; // >= fee: the target pulled at most arrived - fee
        l.refunded = owed - l.fee;
        if (l.refunded != 0) TOKEN.safeTransfer(intent.refundTo, l.refunded);
        if (l.fee != 0) TOKEN.safeTransfer(msg.sender, l.fee);
        _returnNative(intent.refundTo, l.nativeArrived);

        landed = l.landed;
        if (landed) {
            emit Landed(l.h, intent.ref, intent.target, l.depositAddress, l.arrived, l.delivered, l.refunded, l.fee);
        } else {
            emit Bounced(
                l.h,
                intent.ref,
                intent.refundTo,
                l.depositAddress,
                l.expired ? BounceReason.Expired : BounceReason.CallFailed,
                l.arrived,
                l.refunded,
                l.fee,
                l.revertData
            );
        }
    }

    /// @notice refundTo takes back everything waiting at the address, before or after expiry, with no fee.
    ///         The address keeps working: anything sent later can still land or be cancelled.
    function cancel(Intent calldata intent) external nonReentrant returns (uint256 refunded) {
        if (msg.sender != intent.refundTo) revert NotRefundTo();
        Landing memory l;
        l.h = intentHash(intent);
        l.depositAddress = _addressOf(l.h);
        _validate(intent, l.depositAddress);

        _sweep(l);
        refunded = l.arrived;
        if (refunded != 0) TOKEN.safeTransfer(intent.refundTo, refunded);
        _returnNative(intent.refundTo, l.nativeArrived);
        emit Bounced(
            l.h, intent.ref, intent.refundTo, l.depositAddress, BounceReason.Cancelled, l.arrived, refunded, 0, ""
        );
    }

    // ------------------------------------------------------------------ internals

    function _validate(Intent calldata intent, address depositAddress) internal view {
        if (intent.target == address(0)) revert InvalidIntent("target");
        if (intent.refundTo == address(0)) revert InvalidIntent("refundTo");
        // The factory must never call the token itself (it could move other landings' funds) or itself.
        if (intent.target == TOKEN || intent.target == address(this)) revert InvalidIntent("target");
        if (intent.target == depositAddress || intent.refundTo == depositAddress) revert InvalidIntent("self");
        if (intent.refundTo == address(this) || intent.refundTo == TOKEN) revert InvalidIntent("refundTo");
        if (intent.amountOffset != NO_AMOUNT && uint256(intent.amountOffset) + 32 > intent.callData.length) {
            revert InvalidIntent("amountOffset");
        }
        // A fee as large as the minimum could swallow a whole deposit.
        if (intent.keeperFee >= intent.minAmount) revert InvalidIntent("keeperFee");
        if (intent.maxAmount < intent.minAmount) revert InvalidIntent("maxAmount");
    }

    /// @dev Moves everything at the deposit address into the factory and measures only this landing's
    ///      delta: tokens in `l.arrived`, stray tQDAY in `l.nativeArrived`.
    function _sweep(Landing memory l) internal {
        if (IERC20Min(TOKEN).balanceOf(l.depositAddress) == 0 && l.depositAddress.balance == 0) {
            revert NothingToLand();
        }
        l.tokenBefore = IERC20Min(TOKEN).balanceOf(address(this));
        uint256 nativeBefore = address(this).balance;
        new AevdoorLander{salt: l.h}();
        l.arrived = IERC20Min(TOKEN).balanceOf(address(this)) - l.tokenBefore;
        l.nativeArrived = address(this).balance - nativeBefore;
    }

    /// @dev Stray tQDAY that was sent to a deposit address goes to refundTo. Best effort: if refundTo
    ///      can't receive native value, it stays in the factory rather than blocking the tUSD8 refund.
    function _returnNative(address refundTo, uint256 amount) internal {
        if (amount == 0) return;
        (bool ok,) = payable(refundTo).call{value: amount, gas: 30_000}("");
        ok; // ignored on purpose, see above
    }

    /// @dev Approve exactly what's deliverable (never more than maxAmount minus the fee), call the target,
    ///      revoke, measure what it took. Anything above maxAmount stays to be refunded.
    function _deliver(Intent calldata intent, Landing memory l) internal {
        uint256 cap = l.arrived < intent.maxAmount ? l.arrived : intent.maxAmount;
        uint256 amount = cap - l.fee;
        bytes memory data = intent.callData;
        if (intent.amountOffset != NO_AMOUNT) {
            uint256 off = intent.amountOffset;
            assembly {
                mstore(add(add(data, 32), off), amount)
            }
        }
        uint256 balBefore = IERC20Min(TOKEN).balanceOf(address(this));
        TOKEN.safeApprove(intent.target, amount);
        (l.landed, l.revertData) = _callTarget(intent.target, data);
        TOKEN.safeApprove(intent.target, 0);
        uint256 balAfter = IERC20Min(TOKEN).balanceOf(address(this));
        if (l.landed && balAfter < balBefore) l.delivered = balBefore - balAfter;
    }

    function _addressOf(bytes32 h) internal view returns (address) {
        return address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(this), h, LANDER_CODE_HASH)))));
    }

    /// @dev Calls the target without copying unbounded return data, keeping gas back for the refund.
    ///      If the target runs out of the gas it was given, the whole landing reverts: a keeper picks
    ///      the gas limit, so it must not be able to force a good deposit to bounce. A target that can
    ///      never succeed is still refunded after expiry, because the expiry path never calls it.
    function _callTarget(address target, bytes memory data) internal returns (bool ok, bytes memory revertData) {
        if (target.code.length == 0) return (false, "");
        uint256 g = gasleft();
        if (g < GAS_RESERVE + MIN_TARGET_GAS) revert InsufficientGas();
        uint256 forward = g - GAS_RESERVE;
        uint256 ceiling = g - g / 64 - 5_000; // stay under EIP-150's 63/64 so the callee gets exactly `forward`
        if (forward > ceiling) forward = ceiling;
        uint256 before = gasleft();
        uint256 cap = MAX_REVERT_DATA;
        assembly {
            ok := call(forward, target, 0, add(data, 32), mload(data), 0, 0)
            let size := returndatasize()
            if gt(size, cap) { size := cap }
            revertData := mload(0x40)
            mstore(revertData, size)
            returndatacopy(add(revertData, 32), 0, size)
            mstore(0x40, add(add(revertData, 32), and(add(size, 31), not(31))))
        }
        if (ok) {
            revertData = "";
        } else if (before - gasleft() >= forward) {
            revert InsufficientGas();
        }
    }
}
