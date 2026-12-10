// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {Aevdoor} from "../src/Aevdoor.sol";

/// @notice Deploys Aevdoor for the real tUSD8 on Aevum testnet (chain 44005), or on a local fork of it.
///
///   forge script script/Deploy.s.sol --rpc-url aevum --account <keystore> --broadcast
///
/// Refuses any other chain, and refuses to run if tUSD8 isn't where it should be.
contract Deploy is Script {
    address constant TUSD8 = 0x456569838f1d43009A91ebA4263147Afd7233483;
    uint256 constant AEVUM_TESTNET = 44005;
    uint256 constant LOCAL_FORK = 440050; // the starter kit's local fork chain id

    function run() external returns (Aevdoor door) {
        require(block.chainid == AEVUM_TESTNET || block.chainid == LOCAL_FORK, "Aevum testnet or its local fork only");
        require(TUSD8.code.length != 0, "tUSD8 not found on this chain");

        vm.startBroadcast();
        door = new Aevdoor(TUSD8);
        vm.stopBroadcast();

        console2.log("Aevdoor:", address(door));
        console2.log("token:  ", door.TOKEN());
        console2.log("block:  ", block.number);
    }
}
