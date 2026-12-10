// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Aevdoor} from "../src/Aevdoor.sol";
import {AevdoorAllowance} from "../src/AevdoorAllowance.sol";
import {MockTUSD8} from "./mocks/MockTUSD8.sol";
import {Checkout} from "./external/Checkout.sol";

/// An invoice contract where anyone creates an invoice naming themselves as the payee (like InvoiceLink).
contract OpenInvoice {
    IERC20 immutable token;
    mapping(bytes32 => address) public payee;
    mapping(bytes32 => uint256) public amountOf;

    constructor(IERC20 t) {
        token = t;
    }

    function createInvoice(bytes32 id, uint256 amount) external {
        require(payee[id] == address(0), "exists");
        payee[id] = msg.sender;
        amountOf[id] = amount;
    }

    function pay(bytes32 id) external {
        require(token.transferFrom(msg.sender, payee[id], amountOf[id]), "transfer");
    }
}

contract AevdoorAllowanceTest is Test {
    MockTUSD8 token;
    Aevdoor door;
    Checkout checkout;
    AevdoorAllowance allowance;

    address owner = makeAddr("owner");
    address agent = makeAddr("agent");
    address keeper = makeAddr("keeper");
    address merchant = makeAddr("merchant");
    address attacker = makeAddr("attacker");

    uint256 constant FEE = 10_000;

    function setUp() public {
        vm.warp(1_800_000_000);
        token = new MockTUSD8();
        door = new Aevdoor(address(token));
        checkout = new Checkout(IERC20(address(token)), merchant);
        address[] memory targets = new address[](1);
        targets[0] = address(checkout);
        allowance = new AevdoorAllowance(door, owner, agent, 5e6, 20e6, uint64(block.timestamp + 7 days), targets);
        token.mint(address(allowance), 100e6);
    }

    function _order(bytes32 id, uint256 price) internal view returns (Aevdoor.Intent memory i) {
        i.target = address(checkout);
        i.callData = abi.encodeCall(Checkout.pay, (id, price));
        i.amountOffset = door.NO_AMOUNT();
        i.refundTo = owner;
        i.minAmount = price + FEE;
        i.maxAmount = price + FEE;
        i.keeperFee = FEE;
        i.expiry = uint64(block.timestamp + 1 days);
        i.ref = id;
    }

    function test_agentPaysAnAllowedOrder_keeperDelivers() public {
        Aevdoor.Intent memory i = _order("o1", 1e6);
        vm.expectEmit(true, true, false, true, address(allowance));
        emit AevdoorAllowance.Paid(door.intentHash(i), address(checkout), door.addressOf(i), 1e6 + FEE, 1e6 + FEE);
        vm.prank(agent);
        address dep = allowance.pay(i, 1e6 + FEE);
        assertEq(dep, door.addressOf(i));
        vm.prank(keeper);
        assertTrue(door.land(i));
        assertTrue(checkout.isPaid("o1"));
        assertEq(token.balanceOf(merchant), 1e6);
        assertEq(token.balanceOf(agent), 0, "the agent never holds money");
    }

    function test_onlyTheAgent() public {
        Aevdoor.Intent memory i = _order("o1", 1e6);
        vm.expectRevert(AevdoorAllowance.NotAgent.selector);
        vm.prank(attacker);
        allowance.pay(i, 1e6 + FEE);
    }

    function test_revokeStopsTheAgentAtOnce() public {
        vm.prank(owner);
        allowance.revoke();
        Aevdoor.Intent memory i = _order("o1", 1e6);
        vm.expectRevert(AevdoorAllowance.NotAgent.selector);
        vm.prank(agent);
        allowance.pay(i, 1e6 + FEE);
        (uint256 a, uint256 b) = allowance.remaining();
        assertEq(a + b, 0);
    }

    function test_onlyTheOwnerCanRevokeOrWithdraw() public {
        vm.startPrank(agent);
        vm.expectRevert(AevdoorAllowance.NotOwner.selector);
        allowance.revoke();
        vm.expectRevert(AevdoorAllowance.NotOwner.selector);
        allowance.withdraw(agent, 1);
        vm.expectRevert(AevdoorAllowance.NotOwner.selector);
        allowance.setTarget(attacker, true);
        vm.stopPrank();
    }

    function test_expires() public {
        vm.warp(block.timestamp + 8 days);
        Aevdoor.Intent memory i = _order("o1", 1e6);
        vm.expectRevert(AevdoorAllowance.Expired.selector);
        vm.prank(agent);
        allowance.pay(i, 1e6 + FEE);
    }

    /// A prompt-injected agent tries to pay a contract the owner never allowed.
    function test_refusesContractsTheOwnerDidntAllow() public {
        Checkout evil = new Checkout(IERC20(address(token)), attacker);
        Aevdoor.Intent memory i = _order("o1", 1e6);
        i.target = address(evil);
        vm.expectRevert(abi.encodeWithSelector(AevdoorAllowance.TargetNotAllowed.selector, address(evil)));
        vm.prank(agent);
        allowance.pay(i, 1e6 + FEE);
    }

    /// Refunds can't be pointed at the agent or anyone else: a failed or expired payment comes home.
    function test_refundsAlwaysGoToTheOwner() public {
        Aevdoor.Intent memory i = _order("o1", 1e6);
        i.refundTo = attacker;
        vm.expectRevert(abi.encodeWithSelector(AevdoorAllowance.RefundMustGoToOwner.selector, attacker));
        vm.prank(agent);
        allowance.pay(i, 1e6 + FEE);
    }

    function test_perPaymentCap() public {
        Aevdoor.Intent memory i = _order("big", 6e6);
        vm.expectRevert(abi.encodeWithSelector(AevdoorAllowance.OverPerPayment.selector, 6e6 + FEE, 5e6));
        vm.prank(agent);
        allowance.pay(i, 6e6 + FEE);
    }

    function test_dailyCapAndNextDay() public {
        vm.startPrank(agent);
        for (uint256 k; k < 4; ++k) {
            allowance.pay(_order(bytes32(k + 1), 4.9e6), 4.9e6 + FEE); // 19.64 of 20
        }
        Aevdoor.Intent memory i = _order("five", 1e6);
        vm.expectRevert(abi.encodeWithSelector(AevdoorAllowance.OverDailyCap.selector, 4 * (4.9e6 + FEE) + 1e6 + FEE, 20e6));
        allowance.pay(i, 1e6 + FEE);
        vm.warp(block.timestamp + 1 days);
        i = _order("five", 1e6);
        allowance.pay(i, 1e6 + FEE); // a new day
        vm.stopPrank();
        assertEq(allowance.spentToday(), 1e6 + FEE);
    }

    function test_amountMustFitTheIntent() public {
        Aevdoor.Intent memory i = _order("o1", 1e6);
        vm.expectRevert(abi.encodeWithSelector(AevdoorAllowance.AmountOutsideIntent.selector, 2e6, i.minAmount, i.maxAmount));
        vm.prank(agent);
        allowance.pay(i, 2e6);
    }

    function test_refusesExpiredIntents() public {
        Aevdoor.Intent memory i = _order("o1", 1e6);
        i.expiry = uint64(block.timestamp - 1);
        vm.expectRevert(AevdoorAllowance.IntentExpired.selector);
        vm.prank(agent);
        allowance.pay(i, 1e6 + FEE);
    }

    function test_ownerCanWithdrawAndChangeLimits() public {
        vm.startPrank(owner);
        allowance.withdraw(owner, 10e6);
        allowance.setLimits(agent, 1e6, 2e6, uint64(block.timestamp + 1 days));
        vm.stopPrank();
        assertEq(token.balanceOf(owner), 10e6);
        (uint256 a, uint256 b) = allowance.remaining();
        assertEq(a, 1e6);
        assertEq(b, 2e6);
    }

    function testFuzz_neverMoreThanTheDailyCap(uint8 n, uint256 price) public {
        price = bound(price, 190_000, 4.99e6); // the 0.01 fee must be at most 5% of each payment
        uint256 spent;
        vm.startPrank(agent);
        for (uint256 k; k < uint256(n) % 30; ++k) {
            Aevdoor.Intent memory i = _order(bytes32(k + 1), price);
            if (spent + price + FEE > 20e6) {
                vm.expectRevert();
                allowance.pay(i, price + FEE);
                break;
            }
            allowance.pay(i, price + FEE);
            spent += price + FEE;
        }
        vm.stopPrank();
        assertLe(allowance.spentToday(), 20e6);
        assertEq(token.balanceOf(address(allowance)), 100e6 - spent);
    }

    /// A leaked agent key paying a link whose keeper fee is most of the amount, then delivering it itself
    /// to collect the fee: refused, because the fee is capped at 5% of the payment.
    function test_feeHeavyLinkIsRefused() public {
        Aevdoor.Intent memory i = _order(keccak256("fee-drain"), 10_000);
        i.keeperFee = 490_000;
        i.minAmount = 500_000;
        i.maxAmount = 500_000;
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(AevdoorAllowance.FeeTooHigh.selector, 490_000, 25_000));
        allowance.pay(i, 500_000);
    }

    function test_feeAtTheCapIsAllowed() public {
        Aevdoor.Intent memory i = _order(keccak256("fee-at-cap"), 190_000); // 0.20 total, 0.01 fee = 5%
        vm.prank(agent);
        allowance.pay(i, 200_000);
    }

    function testFuzz_feeNeverAboveFivePercent(uint256 fee, uint256 amount) public {
        amount = bound(amount, 1, 5e6);
        fee = bound(fee, 0, amount);
        Aevdoor.Intent memory i = _order(keccak256("fee-fuzz"), 0);
        i.keeperFee = fee;
        i.minAmount = amount;
        i.maxAmount = amount;
        vm.prank(agent);
        if (fee * 10_000 > amount * 500) {
            vm.expectRevert();
            allowance.pay(i, amount);
        } else {
            try allowance.pay(i, amount) {} catch {}
        }
    }

    /// Known limit, kept as a test: the allowlist names contracts, not payees. If the owner allows a contract
    /// where anyone can create an invoice naming themselves (InvoiceLink works this way), a leaked agent key
    /// can pay an attacker's own invoice within the caps. Only allow contracts whose payee is fixed at deploy,
    /// like the starter kit's Checkout. The demo deployment scripts no longer allow InvoiceLink by default.
    function test_knownLimit_aContractWithOpenPayeesLetsAnyoneBeThePayee() public {
        OpenInvoice open = new OpenInvoice(IERC20(address(token)));
        vm.prank(owner);
        allowance.setTarget(address(open), true);
        vm.prank(attacker);
        open.createInvoice("mine", 4_750_000);

        Aevdoor.Intent memory i;
        i.target = address(open);
        i.callData = abi.encodeCall(OpenInvoice.pay, (bytes32("mine")));
        i.amountOffset = door.NO_AMOUNT();
        i.refundTo = owner;
        i.minAmount = 5e6;
        i.maxAmount = 5e6;
        i.keeperFee = 250_000; // exactly 5%
        i.expiry = uint64(block.timestamp + 1 days);
        vm.prank(agent);
        allowance.pay(i, 5e6);
        vm.prank(attacker);
        assertTrue(door.land(i));
        assertEq(token.balanceOf(attacker), 4_750_000 + 250_000); // the invoice plus the fee: all of it
    }

    /// With only the fixed-payee Checkout allowed, the same leaked key can't pay anyone else.
    function test_fixedPayeeAllowlistStopsTheSameAttack() public {
        OpenInvoice open = new OpenInvoice(IERC20(address(token)));
        Aevdoor.Intent memory i;
        i.target = address(open);
        i.callData = abi.encodeCall(OpenInvoice.pay, (bytes32("mine")));
        i.amountOffset = door.NO_AMOUNT();
        i.refundTo = owner;
        i.minAmount = 5e6;
        i.maxAmount = 5e6;
        i.keeperFee = 250_000;
        i.expiry = uint64(block.timestamp + 1 days);
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(AevdoorAllowance.TargetNotAllowed.selector, address(open)));
        allowance.pay(i, 5e6);
    }
}
