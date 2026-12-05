// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {VirviStreamRetainer} from "../src/VirviStreamRetainer.sol";
import {VirviAutoSwapReceiver, ISwapRouter02Minimal} from "../src/VirviAutoSwapReceiver.sol";
import {VirviPrizePool} from "../src/VirviPrizePool.sol";
import {VirviMilestoneEscrow} from "../src/VirviMilestoneEscrow.sol";

contract MockERC20 is ERC20 {
    uint8 private immutable _dec;

    constructor(string memory n, string memory s, uint8 dec_) ERC20(n, s) {
        _dec = dec_;
    }

    function decimals() public view override returns (uint8) {
        return _dec;
    }

    function mint(address to, uint256 amt) external {
        _mint(to, amt);
    }
}

contract MockSwapRouter02 is ISwapRouter02Minimal {
    // 1:1 scaled swap mock: 1 MANA (1e18) -> 0.50 USDC (500_000)
    function exactInputSingle(ExactInputSingleParams calldata params) external payable returns (uint256 amountOut) {
        MockERC20(params.tokenIn).transferFrom(msg.sender, address(this), params.amountIn);
        amountOut = (params.amountIn / 1e12) / 2; // 18 dec -> 6 dec at $0.50
        require(amountOut >= params.amountOutMinimum, "Too little received");
        MockERC20(params.tokenOut).mint(params.recipient, amountOut);
    }
}

contract VirviCreatorVaultsTest is Test {
    address internal constant PAYER = address(0x1001);
    address internal constant RECIPIENT = address(0x2002);
    address internal constant ARBITER = address(0x3003);
    address internal constant WINNER_1 = address(0x4004);
    address internal constant WINNER_2 = address(0x5005);
    address internal constant ATTACKER = address(0x9999);

    MockERC20 internal mana;
    MockERC20 internal usdc;
    MockERC20 internal wpol;
    MockSwapRouter02 internal router;

    function setUp() public {
        mana = new MockERC20("Decentraland MANA", "MANA", 18);
        usdc = new MockERC20("USD Coin", "USDC", 6);
        wpol = new MockERC20("Wrapped POL", "WPOL", 18);
        router = new MockSwapRouter02();

        mana.mint(PAYER, 100_000 ether);
        usdc.mint(PAYER, 100_000 * 1e6);
    }

    // ── 1. VirviStreamRetainer (Immutable Vesting + Cancelable Retainer) ─────

    function test_ImmutableVestingScheduleAndCliff() public {
        uint64 start = uint64(block.timestamp);
        uint64 cliff = start + 30 days;
        uint64 end = start + 120 days;

        VirviStreamRetainer vault = new VirviStreamRetainer(PAYER, RECIPIENT, address(usdc), start, cliff, end, false);
        vm.startPrank(PAYER);
        usdc.approve(address(vault), 1200 * 1e6);
        vault.fund(1200 * 1e6);
        vm.stopPrank();

        // Before cliff: 0 withdrawable
        vm.warp(start + 15 days);
        assertEq(vault.withdrawableAmount(), 0);

        // Non-cancelable cannot be canceled even by payer
        vm.prank(PAYER);
        vm.expectRevert(VirviStreamRetainer.NotCancelable.selector);
        vault.cancel();

        // At 60 days (halfway): 600 USDC withdrawable (permissionless withdraw works)
        vm.warp(start + 60 days);
        assertEq(vault.withdrawableAmount(), 600 * 1e6);
        vm.prank(ATTACKER); // permissionless push still goes strictly to RECIPIENT
        vault.withdraw();
        assertEq(usdc.balanceOf(RECIPIENT), 600 * 1e6);

        // After end: remaining 600 USDC
        vm.warp(end + 1);
        vault.withdraw();
        assertEq(usdc.balanceOf(RECIPIENT), 1200 * 1e6);
    }

    function test_CancelableRetainerSplitsAccruedAndUnvested() public {
        uint64 start = uint64(block.timestamp);
        uint64 end = start + 100 days;

        VirviStreamRetainer retainer = new VirviStreamRetainer(PAYER, RECIPIENT, address(usdc), start, start, end, true);
        // Direct transfer funding works seamlessly via syncDirectDeposits
        vm.prank(PAYER);
        usdc.transfer(address(retainer), 1000 * 1e6);

        vm.warp(start + 25 days);

        // Attacker cannot cancel
        vm.prank(ATTACKER);
        vm.expectRevert(VirviStreamRetainer.Unauthorized.selector);
        retainer.cancel();

        // Payer cancels at 25% -> 250 USDC to recipient, 750 USDC back to payer
        uint256 payerBefore = usdc.balanceOf(PAYER);
        vm.prank(PAYER);
        retainer.cancel();

        assertEq(usdc.balanceOf(RECIPIENT), 250 * 1e6);
        assertEq(usdc.balanceOf(PAYER), payerBefore + 750 * 1e6);
        assertTrue(retainer.canceled());
    }

    // ── 2. VirviAutoSwapReceiver ("Receive in USDC") ─────────────────────────

    function test_AutoSwapReceiverSwapsToImmutableRecipientAndProtectsRescue() public {
        VirviAutoSwapReceiver swapper =
            new VirviAutoSwapReceiver(RECIPIENT, address(usdc), address(router), address(wpol), 3000);

        // Wearable royalties land in MANA (1000 MANA -> 500 USDC at mock rate)
        vm.prank(PAYER);
        mana.transfer(address(swapper), 1000 ether);

        // Rejects zero slippage floor
        vm.expectRevert(VirviAutoSwapReceiver.SlippageTooLow.selector);
        swapper.swapAndForward(address(mana), 0, 0);

        // Permissionless swap sends 500 USDC strictly to RECIPIENT
        vm.prank(ATTACKER);
        uint256 out = swapper.swapAndForward(address(mana), 0, 490 * 1e6);
        assertEq(out, 500 * 1e6);
        assertEq(usdc.balanceOf(RECIPIENT), 500 * 1e6);

        // Rescue is strictly RECIPIENT-only
        mana.mint(address(swapper), 5 ether);
        vm.prank(ATTACKER);
        vm.expectRevert(VirviAutoSwapReceiver.Unauthorized.selector);
        swapper.rescueToken(address(mana));

        vm.prank(RECIPIENT);
        swapper.rescueToken(address(mana));
        assertEq(mana.balanceOf(RECIPIENT), 5 ether);
    }

    // ── 3. VirviPrizePool (Verifiable Pre-Funded Event Prize Vault) ──────────

    function test_PrizePoolAntiRugLockAndWinnerPayout() public {
        uint64 deadline = uint64(block.timestamp + 14 days);
        VirviPrizePool pool = new VirviPrizePool(PAYER, PAYER, address(usdc), deadline, keccak256("event-123"));

        vm.startPrank(PAYER);
        usdc.approve(address(pool), 1000 * 1e6);
        pool.fund(1000 * 1e6);

        // Anti-rug lock: even funder/organizer CANNOT refund before deadline
        vm.expectRevert(VirviPrizePool.RefundLockedUntilDeadline.selector);
        pool.refundUnclaimed();
        vm.stopPrank();

        // Attacker cannot award winners
        address[] memory winners = new address[](2);
        winners[0] = WINNER_1;
        winners[1] = WINNER_2;
        uint256[] memory amounts = new uint256[](2);
        amounts[0] = 600 * 1e6;
        amounts[1] = 250 * 1e6;

        vm.prank(ATTACKER);
        vm.expectRevert(VirviPrizePool.Unauthorized.selector);
        pool.awardWinners(winners, amounts);

        // Organizer pays winners 850 USDC (150 USDC left unallocated)
        vm.prank(PAYER);
        pool.awardWinners(winners, amounts);
        assertEq(usdc.balanceOf(WINNER_1), 600 * 1e6);
        assertEq(usdc.balanceOf(WINNER_2), 250 * 1e6);
        assertEq(pool.totalAwarded(), 850 * 1e6);
        assertEq(pool.prizeBalance(), 150 * 1e6);

        // After deadline, funder recovers unallocated 150 USDC
        vm.warp(deadline + 1);
        uint256 funderBefore = usdc.balanceOf(PAYER);
        vm.prank(PAYER);
        pool.refundUnclaimed();
        assertEq(usdc.balanceOf(PAYER), funderBefore + 150 * 1e6);
    }

    // ── 4. VirviMilestoneEscrow (Commission Milestones & Dispute Safety) ─────

    function test_MilestoneEscrowReleaseAndArbiterDispute() public {
        uint256[] memory milestones = new uint256[](3);
        milestones[0] = 250 * 1e6; // Concept
        milestones[1] = 500 * 1e6; // Build
        milestones[2] = 250 * 1e6; // Launch

        VirviMilestoneEscrow escrow =
            new VirviMilestoneEscrow(PAYER, RECIPIENT, ARBITER, address(usdc), milestones, uint64(block.timestamp + 60 days));

        vm.startPrank(PAYER);
        usdc.approve(address(escrow), 1000 * 1e6);
        escrow.fund(1000 * 1e6);

        // Client releases milestone 0 (250 USDC)
        escrow.releaseMilestone(0);
        assertEq(usdc.balanceOf(RECIPIENT), 250 * 1e6);

        // Cannot double-release milestone 0
        vm.expectRevert(VirviMilestoneEscrow.AlreadyReleased.selector);
        escrow.releaseMilestone(0);
        vm.stopPrank();

        // Provider raises dispute over remaining 750 USDC
        vm.prank(RECIPIENT);
        escrow.raiseDispute();
        assertTrue(escrow.disputed());

        // Client cannot release while disputed
        vm.prank(PAYER);
        vm.expectRevert(VirviMilestoneEscrow.EscrowDisputed.selector);
        escrow.releaseMilestone(1);

        // Attacker cannot resolve dispute
        vm.prank(ATTACKER);
        vm.expectRevert(VirviMilestoneEscrow.Unauthorized.selector);
        escrow.resolveDispute(500 * 1e6, 250 * 1e6);

        // Arbiter resolves 500 to provider, 250 back to client (must sum to exact remaining 750)
        uint256 clientBefore = usdc.balanceOf(PAYER);
        vm.prank(ARBITER);
        escrow.resolveDispute(500 * 1e6, 250 * 1e6);
        assertEq(usdc.balanceOf(RECIPIENT), 750 * 1e6);
        assertEq(usdc.balanceOf(PAYER), clientBefore + 250 * 1e6);
        assertTrue(escrow.resolved());
    }
}
