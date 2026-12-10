// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Checkout} from "../test/external/Checkout.sol";

/// @notice Deploys the starter kit's Checkout (unchanged) as the demo merchant that Aevdoor pays into.
///
///   MERCHANT=0x... forge script script/DeployDemo.s.sol --rpc-url aevum --account <keystore> --broadcast
///
/// MERCHANT defaults to the broadcasting account.
contract DeployDemo is Script {
    address constant TUSD8 = 0x456569838f1d43009A91ebA4263147Afd7233483;

    function run() external returns (Checkout checkout) {
        require(block.chainid == 44005 || block.chainid == 440050, "Aevum testnet or its local fork only");
        require(TUSD8.code.length != 0, "tUSD8 not found on this chain");
        address merchant = vm.envOr("MERCHANT", msg.sender);
        require(merchant != address(0), "MERCHANT");

        vm.startBroadcast();
        checkout = new Checkout(IERC20(TUSD8), merchant);
        vm.stopBroadcast();

        console2.log("Checkout:", address(checkout));
        console2.log("merchant:", merchant);
    }
}
