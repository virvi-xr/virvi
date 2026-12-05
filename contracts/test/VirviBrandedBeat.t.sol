// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {IERC1155} from "@openzeppelin/contracts/token/ERC1155/IERC1155.sol";
import {IERC1155Receiver} from "@openzeppelin/contracts/token/ERC1155/IERC1155Receiver.sol";
import {VirviBrandedBeat} from "../src/VirviBrandedBeat.sol";
import {IERC6454} from "../src/interfaces/IERC6454.sol";

contract RevertingBeatReceiver {
    function onERC1155Received(address, address, uint256, uint256, bytes calldata) external pure returns (bytes4) {
        revert("refuse beat");
    }
}

contract AcceptingBeatReceiver is IERC1155Receiver {
    function onERC1155Received(address, address, uint256, uint256, bytes calldata) external pure returns (bytes4) {
        return IERC1155Receiver.onERC1155Received.selector;
    }

    function onERC1155BatchReceived(address, address, uint256[] calldata, uint256[] calldata, bytes calldata)
        external
        pure
        returns (bytes4)
    {
        return IERC1155Receiver.onERC1155BatchReceived.selector;
    }

    function supportsInterface(bytes4 interfaceId) external pure returns (bool) {
        return interfaceId == type(IERC1155Receiver).interfaceId;
    }
}

contract VirviBrandedBeatTest is Test {
    address constant ORGANIZER = address(0xA11CE);
    address constant NEW_ORGANIZER = address(0xA22CE);
    address constant MINTER = address(0xB0B);
    address constant ATTENDEE = address(0xCAFE);
    address constant ATTENDEE_2 = address(0xBEEF);
    address constant THIEF = address(0xBAD1);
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

        // ERC-1155, ERC-6454, and EIP-4906 interface discovery
        assertTrue(token.supportsInterface(type(IERC1155).interfaceId));
        assertTrue(token.supportsInterface(type(IERC6454).interfaceId));
        assertTrue(token.supportsInterface(bytes4(0x49064906)));
    }

    function test_constructorRejectsBadAddressesAndBaseUri() public {
        vm.expectRevert(VirviBrandedBeat.ZeroAddress.selector);
        new VirviBrandedBeat("Valid", "VAL", address(0), MINTER, BASE_URI);

        vm.expectRevert(VirviBrandedBeat.ZeroAddress.selector);
        new VirviBrandedBeat("Valid", "VAL", ORGANIZER, address(0), BASE_URI);

        vm.expectRevert(VirviBrandedBeat.SameAdminAndMinter.selector);
        new VirviBrandedBeat("Valid", "VAL", ORGANIZER, ORGANIZER, BASE_URI);

        vm.expectRevert(VirviBrandedBeat.BadBaseURI.selector);
        new VirviBrandedBeat("Valid", "VAL", ORGANIZER, MINTER, "https://virvi.io/no-trailing-slash");

        vm.expectRevert(VirviBrandedBeat.BadBaseURI.selector);
        new VirviBrandedBeat("Valid", "VAL", ORGANIZER, MINTER, "");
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

        // Minter cannot alter baseURI
        vm.prank(MINTER);
        vm.expectRevert();
        token.setBaseURI("https://evil.example/");
    }

    function test_soulboundBlocksTransfersAndHolderOnlyBurn() public {
        VirviBrandedBeat token = new VirviBrandedBeat("Soulbound", "SB", ORGANIZER, MINTER, BASE_URI);
        vm.startPrank(MINTER);
        token.createBeat(1, false);
        address[] memory r = new address[](1);
        r[0] = ATTENDEE;
        token.mintTo(1, r);
        vm.stopPrank();

        assertFalse(token.isTransferable(1, ATTENDEE, ATTENDEE_2));
        assertTrue(token.isTransferable(1, address(0), ATTENDEE));
        assertTrue(token.isTransferable(1, ATTENDEE, address(0)));

        // Direct transfer and approved operator transfer both revert
        vm.prank(ATTENDEE);
        vm.expectRevert(abi.encodeWithSelector(VirviBrandedBeat.NotTradeable.selector, 1));
        token.safeTransferFrom(ATTENDEE, ATTENDEE_2, 1, 1, "");

        vm.prank(ATTENDEE);
        token.setApprovalForAll(ATTENDEE_2, true);
        vm.prank(ATTENDEE_2);
        vm.expectRevert(abi.encodeWithSelector(VirviBrandedBeat.NotTradeable.selector, 1));
        token.safeTransferFrom(ATTENDEE, ATTENDEE_2, 1, 1, "");

        // Approved operator CANNOT burn holder's token
        vm.prank(ATTENDEE_2);
        vm.expectRevert(VirviBrandedBeat.OnlyHolderCanBurn.selector);
        token.burn(ATTENDEE, 1, 1);

        // Holder CAN burn their own soulbound token
        vm.prank(ATTENDEE);
        token.burn(ATTENDEE, 1, 1);
        assertEq(token.balanceOf(ATTENDEE, 1), 0);
    }

    function test_closeBeatBlocksFutureMintingAndGuardedBatchSkipsBadReceivers() public {
        VirviBrandedBeat token = new VirviBrandedBeat("Guarded", "GRD", ORGANIZER, MINTER, BASE_URI);
        RevertingBeatReceiver bad = new RevertingBeatReceiver();
        AcceptingBeatReceiver good = new AcceptingBeatReceiver();

        vm.prank(MINTER);
        token.createBeat(10, true);

        // External call to mintOneGuarded is blocked
        vm.prank(MINTER);
        vm.expectRevert(VirviBrandedBeat.OnlySelf.selector);
        token.mintOneGuarded(10, ATTENDEE);

        address[] memory batch = new address[](3);
        batch[0] = address(bad);
        batch[1] = address(good);
        batch[2] = ATTENDEE;

        vm.prank(MINTER);
        uint256 mintedNow = token.mintTo(10, batch);
        assertEq(mintedNow, 2);
        assertEq(token.balanceOf(address(bad), 10), 0);
        assertEq(token.balanceOf(address(good), 10), 1);
        assertEq(token.balanceOf(ATTENDEE, 10), 1);

        // Unauthorized cannot close
        vm.prank(ATTENDEE);
        vm.expectRevert();
        token.closeBeat(10);

        // Admin can close beat independently of minter
        vm.prank(ORGANIZER);
        token.closeBeat(10);
        assertTrue(token.closed(10));

        address[] memory late = new address[](1);
        late[0] = ATTENDEE_2;
        vm.prank(MINTER);
        vm.expectRevert(abi.encodeWithSelector(VirviBrandedBeat.BeatClosedError.selector, 10));
        token.mintTo(10, late);
    }

    function test_reissueFreezesReplacedTradeableCopyAndPreventsThiefAbuse() public {
        VirviBrandedBeat token = new VirviBrandedBeat("Tradeable", "TRD", ORGANIZER, MINTER, BASE_URI);
        vm.startPrank(MINTER);
        token.createBeat(1, true);
        token.createBeat(2, true);
        address[] memory r = new address[](1);
        r[0] = ATTENDEE;
        token.mintTo(1, r);
        token.mintTo(2, r);
        vm.stopPrank();

        // Minter cannot reissue
        uint256[] memory ids = new uint256[](1);
        ids[0] = 1;
        vm.prank(MINTER);
        vm.expectRevert();
        token.reissue(ATTENDEE, ATTENDEE_2, ids);

        // Organizer reissues token #1 to ATTENDEE_2
        vm.prank(ORGANIZER);
        token.reissue(ATTENDEE, ATTENDEE_2, ids);
        assertEq(token.balanceOf(ATTENDEE_2, 1), 1);
        assertFalse(token.isTransferable(1, ATTENDEE, THIEF));
        assertTrue(token.isTransferable(1, ATTENDEE_2, THIEF));

        // Old compromised wallet's copy of #1 is permanently frozen
        vm.prank(ATTENDEE);
        vm.expectRevert(abi.encodeWithSelector(VirviBrandedBeat.ReplacedCopy.selector, 1, ATTENDEE));
        token.safeTransferFrom(ATTENDEE, THIEF, 1, 1, "");

        // Double-reissue from ATTENDEE reverts
        vm.prank(ORGANIZER);
        vm.expectRevert(abi.encodeWithSelector(VirviBrandedBeat.AlreadyReplaced.selector, 1, ATTENDEE));
        token.reissue(ATTENDEE, THIEF, ids);

        // If thief already moved tradeable #2 out of ATTENDEE, reissue reverts (NothingToReplace)
        vm.prank(ATTENDEE);
        token.safeTransferFrom(ATTENDEE, THIEF, 2, 1, "");
        uint256[] memory ids2 = new uint256[](1);
        ids2[0] = 2;
        vm.prank(ORGANIZER);
        vm.expectRevert(abi.encodeWithSelector(VirviBrandedBeat.NothingToReplace.selector, 2, ATTENDEE));
        token.reissue(ATTENDEE, ATTENDEE_2, ids2);
    }

    function test_adminHandoverRespectsDelayAndMovesReissuerRole() public {
        VirviBrandedBeat token = new VirviBrandedBeat("Handover", "HND", ORGANIZER, MINTER, BASE_URI);
        vm.prank(ORGANIZER);
        token.beginDefaultAdminTransfer(NEW_ORGANIZER);

        // Too early before 1-day delay
        vm.prank(NEW_ORGANIZER);
        vm.expectRevert();
        token.acceptDefaultAdminTransfer();

        vm.warp(block.timestamp + 1 days + 1);
        vm.prank(NEW_ORGANIZER);
        token.acceptDefaultAdminTransfer();

        assertEq(token.owner(), NEW_ORGANIZER);
        assertTrue(token.hasRole(token.DEFAULT_ADMIN_ROLE(), NEW_ORGANIZER));
        assertTrue(token.hasRole(token.REISSUER_ROLE(), NEW_ORGANIZER));
        assertFalse(token.hasRole(token.DEFAULT_ADMIN_ROLE(), ORGANIZER));
        assertFalse(token.hasRole(token.REISSUER_ROLE(), ORGANIZER));
    }

    function testFuzz_createAndMintDeduplicatesArbitraryIds(uint256 id, address a, address b) public {
        vm.assume(id > 0);
        vm.assume(a != address(0) && a.code.length == 0);
        vm.assume(b != address(0) && b.code.length == 0);

        VirviBrandedBeat token = new VirviBrandedBeat("Fuzz Beat", "FZB", ORGANIZER, MINTER, BASE_URI);
        vm.startPrank(MINTER);
        token.createBeat(id, false);
        address[] memory list = new address[](3);
        list[0] = a;
        list[1] = b;
        list[2] = a; // duplicate in same batch
        uint256 mintedNow = token.mintTo(id, list);
        vm.stopPrank();

        uint256 expected = a == b ? 1 : 2;
        assertEq(mintedNow, expected);
        assertEq(token.mintedCount(id), expected);
        assertEq(token.balanceOf(a, id), 1);
        assertEq(token.balanceOf(b, id), 1);
    }
}
