// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test, Vm} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Aevdoor, AevdoorLander, SafeToken} from "../src/Aevdoor.sol";
import {MockTUSD8} from "./mocks/MockTUSD8.sol";
import {
    SavingsVault,
    PartialTaker,
    Reverter,
    Greedy,
    GasHog,
    Reenterer,
    NoNative,
    BuyerEscrow,
    TicketShop
} from "./mocks/Targets.sol";
import {Checkout} from "./external/Checkout.sol";

/// Runs with `isolate = true` (foundry.toml): every top-level call is its own transaction, as on Aevum,
/// so a lander's SELFDESTRUCT takes effect between calls exactly as it does on chain.
contract AevdoorTest is Test {
    MockTUSD8 token;
    Aevdoor door;
    SavingsVault vault;

    address payer = makeAddr("payer");
    address beneficiary = makeAddr("beneficiary");
    address refundTo = makeAddr("refundTo");
    address keeper = makeAddr("keeper");

    uint256 constant FEE = 10_000; // 0.01 tUSD8
    uint256 constant MIN = 1_000_000; // 1 tUSD8

    function setUp() public {
        token = new MockTUSD8();
        door = new Aevdoor(address(token));
        vault = new SavingsVault(IERC20(address(token)));
        token.mint(payer, 1_000_000e6);
    }

    // ------------------------------------------------------------------ helpers

    function _vaultIntent(uint64 expiry) internal view returns (Aevdoor.Intent memory i) {
        i.target = address(vault);
        i.callData = abi.encodeCall(SavingsVault.deposit, (beneficiary, 0));
        i.amountOffset = 36; // selector (4) + beneficiary (32)
        i.refundTo = refundTo;
        i.minAmount = MIN;
        i.maxAmount = type(uint256).max;
        i.keeperFee = FEE;
        i.expiry = expiry;
        i.ref = keccak256("savings-ada");
    }

    function _intentFor(address target, bytes memory data, uint32 offset)
        internal
        view
        returns (Aevdoor.Intent memory i)
    {
        i = _vaultIntent(uint64(block.timestamp + 1 days));
        i.target = target;
        i.callData = data;
        i.amountOffset = offset;
    }

    function _pay(Aevdoor.Intent memory i, uint256 amount) internal returns (address a) {
        a = door.addressOf(i);
        vm.prank(payer);
        token.transfer(a, amount); // a plain transfer, as any wallet's Send button would do
    }

    function _land(Aevdoor.Intent memory i) internal returns (bool) {
        vm.prank(keeper);
        return door.land(i);
    }

    // ------------------------------------------------------------------ addresses

    function test_addressIsCreate2OfIntentHash() public view {
        Aevdoor.Intent memory i = _vaultIntent(uint64(block.timestamp + 1 days));
        bytes32 h = keccak256(abi.encode(i));
        bytes32 codeHash = keccak256(type(AevdoorLander).creationCode);
        address expected =
            address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(door), h, codeHash)))));
        assertEq(door.intentHash(i), h);
        assertEq(door.LANDER_CODE_HASH(), codeHash);
        assertEq(door.addressOf(i), expected);
    }

    function test_anyChangeToTheIntentChangesTheAddress() public {
        Aevdoor.Intent memory i = _vaultIntent(uint64(block.timestamp + 1 days));
        address a = door.addressOf(i);
        Aevdoor.Intent memory j = _vaultIntent(uint64(block.timestamp + 1 days));
        j.callData = abi.encodeCall(SavingsVault.deposit, (makeAddr("attacker"), 0));
        assertTrue(door.addressOf(j) != a, "beneficiary");
        j = _vaultIntent(uint64(block.timestamp + 1 days));
        j.refundTo = makeAddr("attacker");
        assertTrue(door.addressOf(j) != a, "refundTo");
        j = _vaultIntent(uint64(block.timestamp + 1 days));
        j.keeperFee = FEE + 1;
        assertTrue(door.addressOf(j) != a, "fee");
    }

    /// The same vector is asserted in sdk/test/sdk.test.js: the SDK and the contract must agree on
    /// every intent hash and deposit address.
    function test_sdkVector() public {
        address factory = 0x00000000000000000000000000000000000aE0D0;
        deployCodeTo("Aevdoor.sol:Aevdoor", abi.encode(address(token)), factory);
        Aevdoor.Intent memory i;
        i.target = 0x1111111111111111111111111111111111111111;
        i.callData = abi.encodePacked(
            bytes4(0x2c44d3e1), bytes32(0xabababababababababababababababababababababababababababababababab), uint256(5)
        );
        i.amountOffset = type(uint32).max;
        i.refundTo = 0x2222222222222222222222222222222222222222;
        i.minAmount = 5_010_000;
        i.maxAmount = 5_010_000;
        i.keeperFee = 10_000;
        i.expiry = 1_800_000_000;
        i.ref = 0xcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd;
        assertEq(Aevdoor(factory).intentHash(i), 0xb05df7704931ab92ca4a913dbcdeea568967f3b427fa7a9c0af37d8a30fe81aa);
        assertEq(Aevdoor(factory).addressOf(i), 0x805A9fDBBA68EAeC31C228d38C7341Ab9D48dfd6);
    }

    // ------------------------------------------------------------------ happy path

    function test_plainTransferLandsInVault() public {
        Aevdoor.Intent memory i = _vaultIntent(uint64(block.timestamp + 1 days));
        address a = _pay(i, 5e6);

        vm.expectEmit(true, true, true, true, address(door));
        emit Aevdoor.Landed(door.intentHash(i), i.ref, address(vault), a, 5e6, 5e6 - FEE, 0, FEE);
        assertTrue(_land(i));

        assertEq(vault.balanceOf(beneficiary), 5e6 - FEE);
        assertEq(token.balanceOf(keeper), FEE);
        assertEq(token.balanceOf(refundTo), 0);
        assertEq(token.balanceOf(a), 0);
        assertEq(token.balanceOf(address(door)), 0);
        assertEq(token.allowance(address(door), address(vault)), 0, "approval revoked");
    }

    function test_sameAddressReusedAcrossTransactions() public {
        Aevdoor.Intent memory i = _vaultIntent(uint64(block.timestamp + 1 days));
        address a = _pay(i, 2e6);
        assertTrue(_land(i));
        assertEq(a.code.length, 0, "lander gone after the landing transaction");

        _pay(i, 3e6);
        assertTrue(_land(i));
        assertEq(vault.balanceOf(beneficiary), 5e6 - 2 * FEE);

        _pay(i, 1e6);
        assertTrue(_land(i));
        assertEq(vault.balanceOf(beneficiary), 6e6 - 3 * FEE);
        assertEq(token.balanceOf(address(door)), 0);
    }

    function test_refundToLandingItsOwnDepositPaysNoFee() public {
        Aevdoor.Intent memory i = _vaultIntent(uint64(block.timestamp + 1 days));
        _pay(i, 5e6);
        vm.prank(refundTo);
        assertTrue(door.land(i));
        assertEq(vault.balanceOf(beneficiary), 5e6);
        assertEq(token.balanceOf(refundTo), 0);
    }

    // ------------------------------------------------------------------ waiting and bouncing

    function test_belowMinimumWaitsForTopUp() public {
        Aevdoor.Intent memory i = _vaultIntent(uint64(block.timestamp + 1 days));
        address a = _pay(i, MIN - 1);
        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(Aevdoor.BelowMinimum.selector, MIN - 1, MIN));
        door.land(i);
        assertEq(token.balanceOf(a), MIN - 1, "money waits at the address");

        _pay(i, 1);
        assertTrue(_land(i));
        assertEq(vault.balanceOf(beneficiary), MIN - FEE);
    }

    function test_nothingToLand() public {
        Aevdoor.Intent memory i = _vaultIntent(uint64(block.timestamp + 1 days));
        vm.prank(keeper);
        vm.expectRevert(Aevdoor.NothingToLand.selector);
        door.land(i);
    }

    function test_expiredIntentRefundsWithoutCallingTarget() public {
        Aevdoor.Intent memory i = _vaultIntent(uint64(block.timestamp + 1 hours));
        address a = _pay(i, 4e6);
        vm.warp(block.timestamp + 2 hours);

        vm.expectEmit(true, true, true, true, address(door));
        emit Aevdoor.Bounced(
            door.intentHash(i), i.ref, refundTo, a, Aevdoor.BounceReason.Expired, 4e6, 4e6 - FEE, FEE, ""
        );
        assertFalse(_land(i));
        assertEq(vault.balanceOf(beneficiary), 0);
        assertEq(token.balanceOf(refundTo), 4e6 - FEE);
        assertEq(token.balanceOf(keeper), FEE);
    }

    function test_expiredSmallerThanFeeAllGoesToKeeperNothingReverts() public {
        Aevdoor.Intent memory i = _vaultIntent(uint64(block.timestamp + 1 hours));
        _pay(i, FEE / 2);
        vm.warp(block.timestamp + 2 hours);
        assertFalse(_land(i));
        assertEq(token.balanceOf(keeper), FEE / 2);
        assertEq(token.balanceOf(refundTo), 0);
    }

    function test_revertingTargetBouncesWithReason() public {
        Reverter r = new Reverter();
        Aevdoor.Intent memory i = _intentFor(address(r), abi.encodeCall(Reverter.deposit, (0)), 4);
        address a = _pay(i, 3e6);

        vm.recordLogs();
        assertFalse(_land(i));
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bytes memory revertData;
        for (uint256 k; k < logs.length; k++) {
            if (logs[k].topics[0] == Aevdoor.Bounced.selector) {
                (,, uint256 arrived, uint256 refunded, uint256 fee, bytes memory rd) =
                    abi.decode(logs[k].data, (address, Aevdoor.BounceReason, uint256, uint256, uint256, bytes));
                assertEq(arrived, 3e6);
                assertEq(refunded, 3e6 - FEE);
                assertEq(fee, FEE);
                revertData = rd;
            }
        }
        assertEq(revertData, abi.encodeWithSignature("Error(string)", "closed"));
        assertEq(token.balanceOf(refundTo), 3e6 - FEE);
        assertEq(token.balanceOf(a), 0);
    }

    function test_targetWithNoCodeBounces() public {
        Aevdoor.Intent memory i = _intentFor(makeAddr("eoa"), abi.encodeCall(Reverter.deposit, (0)), 4);
        _pay(i, 3e6);
        assertFalse(_land(i));
        assertEq(token.balanceOf(refundTo), 3e6 - FEE);
    }

    function test_targetTakingLessRefundsTheRest() public {
        PartialTaker t = new PartialTaker(IERC20(address(token)), 2e6);
        Aevdoor.Intent memory i = _intentFor(address(t), abi.encodeCall(PartialTaker.deposit, (0)), 4);
        address a = _pay(i, 10e6);

        vm.expectEmit(true, true, true, true, address(door));
        emit Aevdoor.Landed(door.intentHash(i), i.ref, address(t), a, 10e6, 2e6, 8e6 - FEE, FEE);
        assertTrue(_land(i));
        assertEq(token.balanceOf(address(t)), 2e6);
        assertEq(token.balanceOf(refundTo), 8e6 - FEE);
    }

    // ------------------------------------------------------------------ cancel

    function test_refundToCancelsAtAnyTimeNoFee_andAddressKeepsWorking() public {
        Aevdoor.Intent memory i = _vaultIntent(uint64(block.timestamp + 1 days));
        address a = _pay(i, 3e6);

        vm.prank(makeAddr("stranger"));
        vm.expectRevert(Aevdoor.NotRefundTo.selector);
        door.cancel(i);

        vm.prank(refundTo);
        assertEq(door.cancel(i), 3e6);
        assertEq(token.balanceOf(refundTo), 3e6);
        assertEq(token.balanceOf(a), 0);

        _pay(i, 2e6);
        assertTrue(_land(i));
        assertEq(vault.balanceOf(beneficiary), 2e6 - FEE);
    }

    function test_cancelRecoversBelowMinimumDeposit() public {
        Aevdoor.Intent memory i = _vaultIntent(uint64(block.timestamp + 1 days));
        _pay(i, MIN / 2);
        vm.prank(refundTo);
        assertEq(door.cancel(i), MIN / 2);
    }

    // ------------------------------------------------------------------ the starter kit's Checkout, unchanged

    function test_starterKitCheckout_exactPrice_paysOrderAndRefundsExtra() public {
        address merchant = makeAddr("merchant");
        Checkout checkout = new Checkout(IERC20(address(token)), merchant);
        bytes32 orderId = keccak256("order-42");
        uint256 price = 7e6;

        Aevdoor.Intent memory i =
            _intentFor(address(checkout), abi.encodeCall(Checkout.pay, (orderId, price)), door.NO_AMOUNT());
        i.minAmount = price + FEE;
        i.maxAmount = type(uint256).max; // waits until the price and the keeper fee have both arrived
        i.ref = orderId;

        address a = _pay(i, price); // short by the fee: waits
        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(Aevdoor.BelowMinimum.selector, price, price + FEE));
        door.land(i);

        _pay(i, 1e6); // now overpaid by 1 tUSD8 - fee
        assertTrue(_land(i));
        assertTrue(checkout.isPaid(orderId));
        assertEq(token.balanceOf(merchant), price);
        assertEq(token.balanceOf(refundTo), 1e6 - FEE, "overpayment back to the payer");
        assertEq(checkout.paymentOf(orderId).payer, address(door), "Checkout records the caller as payer");
        assertEq(token.balanceOf(a), 0);
    }

    function test_starterKitCheckout_secondPaymentBouncesAlreadyPaid() public {
        address merchant = makeAddr("merchant");
        Checkout checkout = new Checkout(IERC20(address(token)), merchant);
        bytes32 orderId = keccak256("order-43");
        Aevdoor.Intent memory i =
            _intentFor(address(checkout), abi.encodeCall(Checkout.pay, (orderId, 2e6)), door.NO_AMOUNT());
        i.minAmount = 2e6 + FEE;
        i.maxAmount = type(uint256).max;

        _pay(i, 2e6 + FEE);
        assertTrue(_land(i));
        _pay(i, 2e6 + FEE); // paid twice by mistake
        assertFalse(_land(i));
        assertEq(token.balanceOf(merchant), 2e6);
        assertEq(token.balanceOf(refundTo), 2e6, "second payment returned, minus the keeper fee");
    }

    function test_starterKitCheckout_amountWrittenIntoCall() public {
        address merchant = makeAddr("merchant");
        Checkout checkout = new Checkout(IERC20(address(token)), merchant);
        bytes32 orderId = keccak256("tip-jar");
        Aevdoor.Intent memory i = _intentFor(address(checkout), abi.encodeCall(Checkout.pay, (orderId, 0)), 36);
        _pay(i, 3e6);
        assertTrue(_land(i));
        assertEq(token.balanceOf(merchant), 3e6 - FEE);
        assertEq(checkout.paymentOf(orderId).amount, 3e6 - FEE);
    }

    // ------------------------------------------------------------------ safety

    function test_greedyTargetCannotTakeStrayFundsHeldByFactory() public {
        token.mint(address(door), 50e6); // e.g. someone sent tUSD8 to the factory by mistake
        Greedy g = new Greedy(IERC20(address(token)));
        Aevdoor.Intent memory i = _intentFor(address(g), abi.encodeCall(Greedy.deposit, (0)), 4);
        _pay(i, 4e6);
        assertTrue(_land(i));
        assertEq(token.balanceOf(address(g)), 4e6 - FEE);
        assertEq(token.balanceOf(address(door)), 50e6, "strays untouched");
    }

    function test_reentryIsBlocked() public {
        Reenterer r = new Reenterer(door, IERC20(address(token)));
        Aevdoor.Intent memory other = _vaultIntent(uint64(block.timestamp + 1 days));
        _pay(other, 2e6);
        r.setOther(other);

        Aevdoor.Intent memory i = _intentFor(address(r), abi.encodeCall(Reenterer.deposit, (0)), 4);
        _pay(i, 3e6);
        assertTrue(_land(i));
        assertTrue(r.reentryBlocked());
        assertEq(token.balanceOf(address(r)), 3e6 - FEE);
        assertEq(token.balanceOf(door.addressOf(other)), 2e6, "the other deposit is untouched");
    }

    function test_underGassedLandingCannotForceABounce() public {
        GasHog hog = new GasHog();
        Aevdoor.Intent memory i = _intentFor(address(hog), abi.encodeCall(GasHog.deposit, (0)), 4);
        address a = _pay(i, 3e6);

        vm.prank(keeper);
        vm.expectRevert(Aevdoor.InsufficientGas.selector);
        door.land{gas: 2_000_000}(i);
        assertEq(token.balanceOf(a), 3e6, "money stays at the address");

        // A target that can never succeed is still refunded once the intent expires.
        vm.warp(block.timestamp + 2 days);
        assertFalse(_land(i));
        assertEq(token.balanceOf(refundTo), 3e6 - FEE);
    }

    function test_blockedRefundToKeepsFundsAtAddress() public {
        Aevdoor.Intent memory i = _vaultIntent(uint64(block.timestamp + 1 hours));
        address a = _pay(i, 3e6);
        token.setBlocked(refundTo, true);
        vm.warp(block.timestamp + 2 hours);
        vm.prank(keeper);
        vm.expectRevert(
            abi.encodeWithSelector(SafeToken.TokenCallFailed.selector, address(token), bytes4(0xa9059cbb)) // transfer
        );
        door.land(i);
        assertEq(token.balanceOf(a), 3e6);
    }

    function test_blockedTargetRevertsThenRefundsAfterExpiry() public {
        Aevdoor.Intent memory i = _vaultIntent(uint64(block.timestamp + 1 hours));
        address a = _pay(i, 3e6);
        token.setBlocked(address(vault), true);
        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(SafeToken.TokenCallFailed.selector, address(token), bytes4(0x095ea7b3)));
        door.land(i);
        assertEq(token.balanceOf(a), 3e6);

        vm.warp(block.timestamp + 2 hours);
        assertFalse(_land(i));
        assertEq(token.balanceOf(refundTo), 3e6 - FEE);
    }

    function test_strayNativeFollowsRefundPath() public {
        Aevdoor.Intent memory i = _vaultIntent(uint64(block.timestamp + 1 days));
        address a = door.addressOf(i);
        vm.deal(a, 1 ether);

        vm.prank(keeper);
        vm.expectRevert(Aevdoor.NothingToLand.selector); // native only: nothing for the target
        door.land(i);

        _pay(i, 2e6);
        assertTrue(_land(i));
        assertEq(refundTo.balance, 1 ether);
        assertEq(address(door).balance, 0);
    }

    function test_cancelRecoversNativeOnlyDeposit() public {
        Aevdoor.Intent memory i = _vaultIntent(uint64(block.timestamp + 1 days));
        vm.deal(door.addressOf(i), 0.5 ether);
        vm.prank(refundTo);
        assertEq(door.cancel(i), 0);
        assertEq(refundTo.balance, 0.5 ether);
    }

    function test_refundToRejectingNativeDoesNotBlockTokens() public {
        NoNative nn = new NoNative();
        Aevdoor.Intent memory i = _vaultIntent(uint64(block.timestamp + 1 days));
        i.refundTo = address(nn);
        vm.deal(door.addressOf(i), 1 ether);
        _pay(i, 2e6);
        assertTrue(_land(i));
        assertEq(vault.balanceOf(beneficiary), 2e6 - FEE);
        assertEq(address(door).balance, 1 ether, "held, not lost, and nothing reverted");
    }

    function test_directNativeSendToFactoryReverts() public {
        vm.deal(payer, 1 ether);
        vm.prank(payer);
        (bool ok,) = address(door).call{value: 1 ether}("");
        assertFalse(ok);
    }

    // ------------------------------------------------------------------ validation

    function test_rejectsBadIntents() public {
        Aevdoor.Intent memory i = _vaultIntent(uint64(block.timestamp + 1 days));

        i.target = address(token);
        vm.expectRevert(abi.encodeWithSelector(Aevdoor.InvalidIntent.selector, "target"));
        door.announce(i);

        i = _vaultIntent(uint64(block.timestamp + 1 days));
        i.target = address(door);
        vm.expectRevert(abi.encodeWithSelector(Aevdoor.InvalidIntent.selector, "target"));
        door.announce(i);

        i = _vaultIntent(uint64(block.timestamp + 1 days));
        i.refundTo = address(0);
        vm.expectRevert(abi.encodeWithSelector(Aevdoor.InvalidIntent.selector, "refundTo"));
        door.announce(i);

        i = _vaultIntent(uint64(block.timestamp + 1 days));
        i.refundTo = address(door);
        vm.expectRevert(abi.encodeWithSelector(Aevdoor.InvalidIntent.selector, "refundTo"));
        door.announce(i);

        i = _vaultIntent(uint64(block.timestamp + 1 days));
        i.amountOffset = uint32(i.callData.length - 31);
        vm.expectRevert(abi.encodeWithSelector(Aevdoor.InvalidIntent.selector, "amountOffset"));
        door.announce(i);

        i = _vaultIntent(uint64(block.timestamp + 1 days));
        i.keeperFee = i.minAmount;
        vm.expectRevert(abi.encodeWithSelector(Aevdoor.InvalidIntent.selector, "keeperFee"));
        door.announce(i);
    }

    function test_constructorRejectsNonContractToken() public {
        vm.expectRevert(abi.encodeWithSelector(Aevdoor.InvalidIntent.selector, "token"));
        new Aevdoor(makeAddr("not-a-token"));
    }

    // ------------------------------------------------------------------ discovery and status

    function test_announceEmitsAddressAndIntent() public {
        Aevdoor.Intent memory i = _vaultIntent(uint64(block.timestamp + 1 days));
        vm.expectEmit(true, true, false, true, address(door));
        emit Aevdoor.Announced(door.intentHash(i), door.addressOf(i), i);
        assertEq(door.announce(i), door.addressOf(i));
    }

    function test_statusReportsWhatALandingWouldDo() public {
        Aevdoor.Intent memory i = _vaultIntent(uint64(block.timestamp + 1 hours));
        (uint256 w, bool e, bool r) = door.status(i);
        assertEq(w, 0);
        assertFalse(e);
        assertFalse(r);
        _pay(i, MIN - 1);
        (w,, r) = door.status(i);
        assertEq(w, MIN - 1);
        assertFalse(r, "below minimum");
        vm.warp(block.timestamp + 2 hours);
        (, e, r) = door.status(i);
        assertTrue(e);
        assertTrue(r, "expired: ready to refund");
    }

    // ------------------------------------------------------------------ fuzz: money is conserved

    function testFuzz_everyUnitIsAccountedFor(uint256 arrived, uint256 take, uint256 fee, uint256 strays) public {
        fee = bound(fee, 0, 1e6);
        arrived = bound(arrived, fee + 1, 1e12);
        take = bound(take, 0, arrived - fee);
        strays = bound(strays, 0, 1e12);
        token.mint(address(door), strays);

        PartialTaker t = new PartialTaker(IERC20(address(token)), take);
        Aevdoor.Intent memory i = _intentFor(address(t), abi.encodeCall(PartialTaker.deposit, (0)), 4);
        i.keeperFee = fee;
        i.minAmount = fee + 1;
        i.maxAmount = type(uint256).max;
        _pay(i, arrived);
        assertTrue(_land(i));

        assertEq(token.balanceOf(address(t)), take, "target");
        assertEq(token.balanceOf(keeper), fee, "keeper");
        assertEq(token.balanceOf(refundTo), arrived - fee - take, "refund");
        assertEq(token.balanceOf(address(door)), strays, "factory keeps only strays");
        assertEq(token.balanceOf(door.addressOf(i)), 0, "address emptied");
    }

    // ------------------------------------------------------------------ v2: caller rights and maxAmount

    /// The review's proof of concept: Alice pays an escrow deposit through Aevdoor, so the escrow's buyer
    /// is Aevdoor. Mallory writes her own intent that calls refund(id) with herself as refundTo. In v1 the
    /// escrow's 100 tUSD8 refund was counted as Mallory's landing and sent to her. v2 reverts the landing.
    function test_v2_escrowRefundCantBeStolen() public {
        address mallory = makeAddr("mallory");
        BuyerEscrow escrow = new BuyerEscrow(IERC20(address(token)));
        Aevdoor.Intent memory alice = _intentFor(address(escrow), abi.encodeCall(BuyerEscrow.deposit, (7, 0)), 36);
        _pay(alice, 100e6 + FEE);
        assertTrue(_land(alice));
        assertEq(escrow.buyer(7), address(door), "the escrow's buyer is Aevdoor");
        assertEq(escrow.held(7), 100e6);

        Aevdoor.Intent memory steal =
            _intentFor(address(escrow), abi.encodeCall(BuyerEscrow.refund, (7)), door.NO_AMOUNT());
        steal.refundTo = mallory;
        steal.minAmount = 2;
        steal.keeperFee = 0;
        _pay(steal, 2);
        vm.expectRevert(abi.encodeWithSelector(Aevdoor.UnexpectedInflow.selector, 100e6));
        vm.prank(mallory);
        door.land(steal);

        assertEq(token.balanceOf(mallory), 0, "Mallory gets nothing");
        assertEq(escrow.held(7), 100e6, "the deposit stays in the escrow");
        // Mallory can only take back her own 2 units.
        vm.prank(mallory);
        assertEq(door.cancel(steal), 2);
    }

    /// Known limit, kept as a test so it can't be forgotten: anything a target gives the caller belongs to
    /// Aevdoor, and anyone can write an intent that moves it. Aevdoor can't tell a ticket from an invoice,
    /// so the rule is in the docs, the SDK, the pay page and the agent: only targets that settle to a party
    /// fixed in advance and give the caller nothing.
    function test_v2_knownLimit_rightsGivenToTheCallerCanBeTaken() public {
        address mallory = makeAddr("mallory");
        TicketShop shop = new TicketShop(IERC20(address(token)));
        Aevdoor.Intent memory buy = _intentFor(address(shop), abi.encodeCall(TicketShop.buy, (0)), 4);
        _pay(buy, 5e6 + FEE);
        assertTrue(_land(buy));
        assertEq(shop.ownerOf(1), address(door), "the ticket went to Aevdoor, not the payer");

        Aevdoor.Intent memory take = _intentFor(
            address(shop), abi.encodeCall(TicketShop.transferFrom, (address(door), mallory, 1)), door.NO_AMOUNT()
        );
        take.refundTo = mallory;
        take.minAmount = 1;
        take.keeperFee = 0;
        _pay(take, 1);
        vm.prank(mallory);
        assertTrue(door.land(take));
        assertEq(shop.ownerOf(1), mallory, "so never point a link at a contract like this");
    }

    function test_v2_maxAmountCapsWhatIsDelivered() public {
        Aevdoor.Intent memory i = _vaultIntent(uint64(block.timestamp + 1 days));
        i.maxAmount = 2e6;
        _pay(i, 10e6); // an accidental 5x overpayment
        assertTrue(_land(i));
        assertEq(vault.balanceOf(beneficiary), 2e6 - FEE, "delivers at most maxAmount minus the fee");
        assertEq(token.balanceOf(keeper), FEE);
        assertEq(token.balanceOf(refundTo), 8e6, "the rest goes back");
    }

    function test_v2_maxAmountBelowMinimumIsInvalid() public {
        Aevdoor.Intent memory i = _vaultIntent(uint64(block.timestamp + 1 days));
        i.maxAmount = i.minAmount - 1;
        vm.expectRevert(abi.encodeWithSelector(Aevdoor.InvalidIntent.selector, "maxAmount"));
        door.announce(i);
    }

    function testFuzz_v2_neverDeliversMoreThanMax(uint256 arrived, uint256 max) public {
        max = bound(max, MIN, 1e12);
        arrived = bound(arrived, MIN, 1e12);
        Aevdoor.Intent memory i = _vaultIntent(uint64(block.timestamp + 1 days));
        i.maxAmount = max;
        _pay(i, arrived);
        assertTrue(_land(i));
        uint256 cap = arrived < max ? arrived : max;
        assertEq(vault.balanceOf(beneficiary), cap - FEE);
        assertEq(token.balanceOf(refundTo), arrived - cap);
        assertEq(token.balanceOf(address(door)), 0);
    }
}
