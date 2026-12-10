// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Checkout} from "../test/external/Checkout.sol";

/// @notice Deploys the starter kit's Checkout (unchanged) as the demo merchant that Aevdoor pays into.
///
///   MERCHANT=0x... forge script script/DeployDemo.s.sol --rpc-url aevum --account <keystore> --broadcast --legacy
///
/// MERCHANT is required: the wallet that receives the demo payments. It has no default, because a
/// script's msg.sender is Foundry's default sender (an address nobody controls) unless --sender is set.
contract DeployDemo is Script {
    address constant TUSD8 = 0x456569838f1d43009A91ebA4263147Afd7233483;

    function run() external returns (Checkout checkout) {
        require(block.chainid == 44005 || block.chainid == 440050, "Aevum testnet or its local fork only");
        require(TUSD8.code.length != 0, "tUSD8 not found on this chain");
        address merchant = vm.envOr("MERCHANT", address(0));
        require(merchant != address(0), "set MERCHANT=0x... (the wallet that receives demo payments)");
        require(merchant != 0x1804c8AB1F12E6bbf3894d4083f33e07309d1f38, "MERCHANT is Foundry's default sender");

        vm.startBroadcast();
        checkout = new Checkout(IERC20(TUSD8), merchant);
        vm.stopBroadcast();

        console2.log("Checkout:", address(checkout));
        console2.log("merchant:", merchant);
    }
}
