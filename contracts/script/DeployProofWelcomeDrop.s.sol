// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Script, console} from "forge-std/Script.sol";
import {VirviProofWelcomeDrop} from "../src/VirviProofWelcomeDrop.sol";

/// Deploys VirviProofWelcomeDrop to Polygon (137) or Polygon Amoy (80002).
///
/// Required env vars:
/// - DROP_OWNER: immutable owner address (can pause, rotate signer, withdraw remaining MANA)
/// - DROP_TOKEN: ERC-20 token address (Polygon MANA: 0xA1c57f48F0Deb89f569dFbE6E2B7f46D33606fD4 on chain 137)
/// - DROP_SIGNER: public address of the server's EIP-712 signing key (must differ from DROP_OWNER)
/// - EXPECTED_CHAIN_ID: 137 (Polygon) or 80002 (Polygon Amoy)
///
/// Optional env vars (default to 100 MANA × 50 claims):
/// - DROP_AMOUNT_PER_CLAIM_WEI: default 100e18
/// - DROP_MAX_CLAIMS: default 50
contract DeployProofWelcomeDrop is Script {
    address public constant POLYGON_MANA = 0xA1c57f48F0Deb89f569dFbE6E2B7f46D33606fD4;

    error WrongChain(uint256 expected, uint256 actual);
    error OwnerIsSigner();
    error UnexpectedMainnetToken(address expected, address actual);
    error PostDeployCheckFailed();

    function run() external returns (VirviProofWelcomeDrop) {
        uint256 amountPerClaim = vm.envOr("DROP_AMOUNT_PER_CLAIM_WEI", uint256(100 ether));
        uint256 maxClaims = vm.envOr("DROP_MAX_CLAIMS", uint256(50));
        return deploy(
            vm.envAddress("DROP_OWNER"),
            vm.envAddress("DROP_TOKEN"),
            vm.envAddress("DROP_SIGNER"),
            amountPerClaim,
            maxClaims,
            vm.envUint("EXPECTED_CHAIN_ID")
        );
    }

    function deploy(
        address dropOwner,
        address dropToken,
        address dropSigner,
        uint256 amountPerClaim,
        uint256 maxClaims,
        uint256 expectedChainId
    ) public returns (VirviProofWelcomeDrop drop) {
        if (block.chainid != expectedChainId) revert WrongChain(expectedChainId, block.chainid);
        if (dropOwner == dropSigner) revert OwnerIsSigner();
        if (block.chainid == 137 && dropToken != POLYGON_MANA) {
            revert UnexpectedMainnetToken(POLYGON_MANA, dropToken);
        }

        vm.startBroadcast();
        drop = new VirviProofWelcomeDrop(dropOwner, dropToken, dropSigner, amountPerClaim, maxClaims);
        vm.stopBroadcast();

        if (
            drop.owner() != dropOwner || drop.token() != dropToken || drop.signer() != dropSigner
                || drop.amountPerClaim() != amountPerClaim || drop.maxClaims() != maxClaims
                || drop.claimsLeft() != maxClaims || drop.paused()
        ) revert PostDeployCheckFailed();

        console.log("VirviProofWelcomeDrop deployed at", address(drop));
        console.log("Chain id", block.chainid);
        console.log("Owner", dropOwner);
        console.log("Token", dropToken);
        console.log("Signer", dropSigner);
        console.log("Amount per claim (wei)", amountPerClaim);
        console.log("Max claims", maxClaims);
    }
}
