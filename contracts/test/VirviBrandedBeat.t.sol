// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {VirviBrandedBeat} from "../src/VirviBrandedBeat.sol";

contract VirviBrandedBeatTest is Test {
    address constant ORGANIZER = address(0xA11CE);
    address constant MINTER = address(0xB0B);
    address constant ATTENDEE = address(0xCAFE);
    address constant DEPLOYER = address(0xD00D);
    string constant BASE_URI = "https://virvi.io/api/beats/metadata/";

    function test_deploysWithBrandedMetadataAndCustomerOwnership() public {
        vm.prank(DEPLOYER);
        VirviBrandedBeat token = new VirviBrandedBeat("Roustan Memento", "MEMENTO", ORGANIZER, MINTER, BASE_URI);

        assertEq(token.name(), "Roustan Memento");
        assertEq(token.symbol(), "MEMENTO");
        assertEq(token.owner(), ORGANIZER);
        assertTrue(token.hasRole(token.DEFAULT_ADMIN_ROLE(), ORGANIZER));
        assertTrue(token.hasRole(token.REISSUER_ROLE(), ORGANIZER));
        assertTrue(token.hasRole(token.MINTER_ROLE(), MINTER));
        // Deployer gets zero roles; Virvi minter never holds admin/reissuer
        assertFalse(token.hasRole(token.DEFAULT_ADMIN_ROLE(), DEPLOYER));
        assertFalse(token.hasRole(token.MINTER_ROLE(), DEPLOYER));
        assertFalse(token.hasRole(token.DEFAULT_ADMIN_ROLE(), MINTER));
        assertFalse(token.hasRole(token.REISSUER_ROLE(), MINTER));
    }

    function test_minterCanCreateAndMintAndOwnerCanRevokeAnytime() public {
        VirviBrandedBeat token = new VirviBrandedBeat("Old Guy Pit Pass", "PITPASS", ORGANIZER, MINTER, BASE_URI);

        vm.startPrank(MINTER);
        token.createBeat(1, false);
        address[] memory recipients = new address[](1);
        recipients[0] = ATTENDEE;
        uint256 count = token.mintTo(1, recipients);
        assertEq(count, 1);
        assertEq(token.balanceOf(ATTENDEE, 1), 1);
        // 1-per-wallet dedupe on retry
        assertEq(token.mintTo(1, recipients), 0);
        vm.stopPrank();

        // Organizer revokes Virvi minter role
        bytes32 minterRole = token.MINTER_ROLE();
        vm.prank(ORGANIZER);
        token.revokeRole(minterRole, MINTER);
        assertFalse(token.hasRole(minterRole, MINTER));

        vm.prank(MINTER);
        vm.expectRevert();
        token.createBeat(2, false);
    }

    function test_rejectsEmptyOrOversizedMetadata() public {
        vm.expectRevert(VirviBrandedBeat.BadCollectionMetadata.selector);
        new VirviBrandedBeat("", "SYM", ORGANIZER, MINTER, BASE_URI);

        vm.expectRevert(VirviBrandedBeat.BadCollectionMetadata.selector);
        new VirviBrandedBeat("Valid Name", "", ORGANIZER, MINTER, BASE_URI);

        vm.expectRevert(VirviBrandedBeat.BadCollectionMetadata.selector);
        new VirviBrandedBeat("Valid Name", "WAYTOOLONGSYMBOL123", ORGANIZER, MINTER, BASE_URI);
    }

    function test_ownerCanUpdateBaseUriIndependently() public {
        VirviBrandedBeat token = new VirviBrandedBeat("Indie Fest", "INDIE", ORGANIZER, MINTER, BASE_URI);
        vm.prank(ORGANIZER);
        token.setBaseURI("ipfs://QmExampleHash/");
        assertEq(token.uri(7), "ipfs://QmExampleHash/7.json");
        assertEq(token.contractURI(), "ipfs://QmExampleHash/contract.json");
    }
}
