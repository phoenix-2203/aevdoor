// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Aevdoor} from "../src/Aevdoor.sol";
import {AevdoorAllowance} from "../src/AevdoorAllowance.sol";
import {Checkout} from "../test/external/Checkout.sol";

/// @notice Deploys Aevdoor v2, a demo Checkout (unchanged from the Aevum starter kit) and an on-chain
///         allowance for one AI agent, then funds the allowance. Aevum testnet or its local fork only.
///
///   MERCHANT=0x… AGENT=0x… forge script script/DeployV2.s.sol --rpc-url aevum --account <keystore> --broadcast --legacy
///
/// Optional: PER_PAYMENT (default 0.5 tUSD8), PER_DAY (1 tUSD8), DAYS (14), FUND (1 tUSD8), EXTRA_TARGET
/// (another reviewed contract the agent may pay, default InvoiceLink). Amounts are in token units (6 decimals).
contract DeployV2 is Script {
    address constant TUSD8 = 0x456569838f1d43009A91ebA4263147Afd7233483;
    address constant INVOICELINK = 0xF34b15038D3235BA70E2Da10697E1BFAc4eA2da0; // another team's live contract

    function run() external returns (Aevdoor door, Checkout checkout, AevdoorAllowance allowance) {
        require(block.chainid == 44005 || block.chainid == 440050, "Aevum testnet or its local fork only");
        require(TUSD8.code.length != 0, "tUSD8 not found on this chain");
        address merchant = vm.envAddress("MERCHANT");
        address agent = vm.envAddress("AGENT");
        uint256 perPayment = vm.envOr("PER_PAYMENT", uint256(500_000));
        uint256 perDay = vm.envOr("PER_DAY", uint256(1_000_000));
        uint256 fund = vm.envOr("FUND", uint256(1_000_000));
        uint64 expiresAt = uint64(block.timestamp + vm.envOr("DAYS", uint256(14)) * 1 days);
        address extra = vm.envOr("EXTRA_TARGET", INVOICELINK);

        vm.startBroadcast();
        door = new Aevdoor(TUSD8);
        checkout = new Checkout(IERC20(TUSD8), merchant);
        address[] memory targets = new address[](extra == address(0) || extra.code.length == 0 ? 1 : 2);
        targets[0] = address(checkout);
        if (targets.length == 2) targets[1] = extra;
        // The broadcaster owns the allowance: refunds come back to it, and it can revoke the agent.
        allowance = new AevdoorAllowance(door, msg.sender, agent, perPayment, perDay, expiresAt, targets);
        if (fund != 0) IERC20(TUSD8).transfer(address(allowance), fund);
        vm.stopBroadcast();

        console2.log("AEVDOOR=%s", address(door));
        console2.log("CHECKOUT=%s", address(checkout));
        console2.log("ALLOWANCE=%s", address(allowance));
        console2.log("FROM_BLOCK=%s", block.number);
        console2.log("owner %s, agent %s, merchant %s", msg.sender, agent, merchant);
    }
}
