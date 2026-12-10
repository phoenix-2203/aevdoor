// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Aevdoor} from "../src/Aevdoor.sol";
import {AevdoorAllowance} from "../src/AevdoorAllowance.sol";

/// @notice Deploys an AevdoorAllowance for one AI agent against an existing Aevdoor, then funds it.
///
///   OWNER=0x… AGENT=0x… AEVDOOR=0x… CHECKOUT=0x… forge script script/DeployAllowance.s.sol \
///     --rpc-url aevum --account <keystore> --sender <OWNER> --broadcast --legacy
///
/// OWNER is required and must be the broadcasting wallet: it receives refunds and can revoke the agent.
/// (Inside a Forge script, msg.sender is Foundry's default sender unless --sender is given, so the owner
/// is never taken from msg.sender.) Optional: PER_PAYMENT (0.5 tUSD8), PER_DAY (1), DAYS (14),
/// FUND (0.5 tUSD8), EXTRA_TARGET (none: allow only
/// contracts whose payee is fixed at deploy; InvoiceLink lets anyone name themselves payee).
contract DeployAllowance is Script {
    address constant TUSD8 = 0x456569838f1d43009A91ebA4263147Afd7233483;
    address constant FOUNDRY_DEFAULT_SENDER = 0x1804c8AB1F12E6bbf3894d4083f33e07309d1f38;

    function run() external returns (AevdoorAllowance allowance) {
        require(block.chainid == 44005 || block.chainid == 440050, "Aevum testnet or its local fork only");
        address owner = vm.envAddress("OWNER");
        require(owner != FOUNDRY_DEFAULT_SENDER && owner != address(0), "OWNER must be your own wallet");
        require(msg.sender == owner, "pass --sender <OWNER> so the funding comes from the owner");
        address agent = vm.envAddress("AGENT");
        Aevdoor door = Aevdoor(vm.envAddress("AEVDOOR"));
        require(door.TOKEN() == TUSD8, "AEVDOOR is not an Aevdoor for tUSD8");
        address checkout = vm.envAddress("CHECKOUT");
        address extra = vm.envOr("EXTRA_TARGET", address(0));
        uint256 fund = vm.envOr("FUND", uint256(500_000));

        address[] memory targets = new address[](extra.code.length == 0 ? 1 : 2);
        targets[0] = checkout;
        if (targets.length == 2) targets[1] = extra;

        vm.startBroadcast(owner);
        allowance = new AevdoorAllowance(
            door,
            owner,
            agent,
            vm.envOr("PER_PAYMENT", uint256(500_000)),
            vm.envOr("PER_DAY", uint256(1_000_000)),
            uint64(block.timestamp + vm.envOr("DAYS", uint256(14)) * 1 days),
            targets
        );
        if (fund != 0) IERC20(TUSD8).transfer(address(allowance), fund);
        vm.stopBroadcast();

        require(allowance.owner() == owner, "owner mismatch");
        console2.log("ALLOWANCE=%s", address(allowance));
        console2.log("owner %s, agent %s", allowance.owner(), allowance.agent());
    }
}
