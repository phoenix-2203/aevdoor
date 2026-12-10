// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Aevdoor} from "../../src/Aevdoor.sol";
import {Checkout} from "../external/Checkout.sol";

interface ITUSD8 is IERC20 {
    function DOMAIN_SEPARATOR() external view returns (bytes32);
    function isBlacklisted(address who) external view returns (bool);
    function transferWithAuthorization(
        address from,
        address to,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external;
}

/// @notice Aevdoor against the REAL tUSD8 on a local fork of Aevum testnet. No funds needed: `deal`
///         writes balances into the fork only. Skipped unless AEVUM_FORK=1:
///         AEVUM_FORK=1 forge test --match-path 'test/fork/*'
contract AevumForkTest is Test {
    ITUSD8 constant TUSD8 = ITUSD8(0x456569838f1d43009A91ebA4263147Afd7233483);
    bytes32 constant TRANSFER_WITH_AUTHORIZATION_TYPEHASH =
        0x7c7c6cdb67a18743f49ec6fa9b35f50d52ed05cbed4cc592e13b44501c1a2267;

    Aevdoor door;
    Checkout checkout;
    address merchant = makeAddr("merchant");
    address refundTo = makeAddr("refundTo");
    address keeper = makeAddr("keeper");
    uint256 constant FEE = 10_000;

    function setUp() public {
        if (!vm.envOr("AEVUM_FORK", false)) vm.skip(true);
        vm.createSelectFork(vm.rpcUrl("aevum"));
        door = new Aevdoor(address(TUSD8));
        checkout = new Checkout(TUSD8, merchant);
    }

    function _orderIntent(bytes32 orderId, uint256 price) internal view returns (Aevdoor.Intent memory i) {
        i.target = address(checkout);
        i.callData = abi.encodeCall(Checkout.pay, (orderId, price));
        i.amountOffset = door.NO_AMOUNT();
        i.refundTo = refundTo;
        i.minAmount = price + FEE;
        i.maxAmount = type(uint256).max;
        i.keeperFee = FEE;
        i.expiry = uint64(block.timestamp + 1 days);
        i.ref = orderId;
    }

    function test_fork_isAevumAndRealToken() public view {
        assertEq(block.chainid, 44005);
        assertEq(TUSD8.DOMAIN_SEPARATOR(), 0x7838e6c46f8f9874236c9747d9896552a03d22c7c3e701b198879de2cb658022);
        assertEq(
            TRANSFER_WITH_AUTHORIZATION_TYPEHASH,
            keccak256(
                "TransferWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)"
            )
        );
    }

    function test_fork_plainTransferPaysStarterKitCheckout() public {
        address payer = makeAddr("payer");
        deal(address(TUSD8), payer, 10e6);
        bytes32 orderId = keccak256("fork-order-1");
        Aevdoor.Intent memory i = _orderIntent(orderId, 2e6);
        address a = door.addressOf(i);

        vm.prank(payer);
        TUSD8.transfer(a, 2e6 + FEE + 500_000); // overpays by 0.5

        vm.prank(keeper);
        assertTrue(door.land(i));
        assertTrue(checkout.isPaid(orderId));
        assertEq(TUSD8.balanceOf(merchant), 2e6);
        assertEq(TUSD8.balanceOf(keeper), FEE);
        assertEq(TUSD8.balanceOf(refundTo), 500_000);
        assertEq(TUSD8.balanceOf(address(door)), 0);
        assertEq(TUSD8.allowance(address(door), address(checkout)), 0);
    }

    function test_fork_addressReusedWithRealToken() public {
        address payer = makeAddr("payer");
        deal(address(TUSD8), payer, 10e6);
        // One order, paid twice to the same address: the first landing pays it, the second bounces
        // (AlreadyPaid). Both sweep the same CREATE2 address, in separate transactions.
        Aevdoor.Intent memory i;
        i.target = address(checkout);
        i.callData = abi.encodeCall(Checkout.pay, (keccak256("fork-reuse"), 1e6));
        i.amountOffset = door.NO_AMOUNT();
        i.refundTo = refundTo;
        i.minAmount = 1e6;
        i.maxAmount = type(uint256).max;
        i.keeperFee = 0;
        i.expiry = uint64(block.timestamp + 1 days);
        address a = door.addressOf(i);

        vm.prank(payer);
        TUSD8.transfer(a, 1e6);
        vm.prank(keeper);
        assertTrue(door.land(i));
        assertEq(a.code.length, 0);

        vm.prank(payer);
        TUSD8.transfer(a, 1e6);
        vm.prank(keeper);
        assertFalse(door.land(i)); // second payment for the same order: bounced, not lost
        assertEq(TUSD8.balanceOf(refundTo), 1e6);
        assertEq(TUSD8.balanceOf(a), 0);
    }

    function test_fork_gaslessPayerSignsTransferWithAuthorizationToDepositAddress() public {
        (address payer, uint256 key) = makeAddrAndKey("gasless-payer");
        deal(address(TUSD8), payer, 5e6);
        assertEq(payer.balance, 0, "payer holds no tQDAY at all");
        bytes32 orderId = keccak256("fork-order-gasless");
        Aevdoor.Intent memory i = _orderIntent(orderId, 3e6);
        address a = door.addressOf(i);

        uint256 value = 3e6 + FEE;
        uint256 validBefore = block.timestamp + 1 hours;
        bytes32 nonce = keccak256(abi.encode(door.intentHash(i), uint256(1)));
        bytes32 structHash = keccak256(
            abi.encode(TRANSFER_WITH_AUTHORIZATION_TYPEHASH, payer, a, value, uint256(0), validBefore, nonce)
        );
        (uint8 v, bytes32 r, bytes32 s) =
            vm.sign(key, keccak256(abi.encodePacked("\x19\x01", TUSD8.DOMAIN_SEPARATOR(), structHash)));

        vm.prank(makeAddr("relayer"));
        TUSD8.transferWithAuthorization(payer, a, value, 0, validBefore, nonce, v, r, s);
        vm.prank(keeper);
        assertTrue(door.land(i));
        assertTrue(checkout.isPaid(orderId));
        assertEq(TUSD8.balanceOf(merchant), 3e6);
        assertEq(TUSD8.balanceOf(payer), 5e6 - value);
    }
}
