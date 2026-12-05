// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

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

contract RevertingReceiver {
    receive() external payable {
        revert("no native");
    }

    function claimFromRetainer(VirviStreamRetainer retainer, address to) external returns (uint256) {
        return retainer.claimDeferredTo(to);
    }

    function claimFromEscrow(VirviMilestoneEscrow escrow, address to) external returns (uint256) {
        return escrow.claimPending(to);
    }

    function claimFromPrizePool(VirviPrizePool pool, address to) external returns (uint256) {
        return pool.claimPrize(to);
    }
}

contract VirviCreatorVaultsTest is Test {
    address internal constant PAYER = address(0x1001);
    address internal constant RECIPIENT = address(0x2002);
    address internal constant OPERATOR = address(0x2222);
    address internal constant ARBITER = address(0x3003);
    address internal constant WINNER_1 = address(0x4004);
    address internal constant WINNER_2 = address(0x5005);
    address internal constant SAFE_FALLBACK = address(0x6006);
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
        vm.deal(PAYER, 100 ether);
        vm.deal(ATTACKER, 10 ether);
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

        vm.warp(start + 15 days);
        assertEq(vault.withdrawableAmount(), 0);

        vm.prank(PAYER);
        vm.expectRevert(VirviStreamRetainer.NotCancelable.selector);
        vault.cancel();

        vm.warp(start + 60 days);
        assertEq(vault.withdrawableAmount(), 600 * 1e6);
        vm.prank(ATTACKER);
        vault.withdraw();
        assertEq(usdc.balanceOf(RECIPIENT), 600 * 1e6);

        vm.warp(end + 1);
        vault.withdraw();
        assertEq(usdc.balanceOf(RECIPIENT), 1200 * 1e6);
    }

    function test_CancelableRetainerSplitsAccruedAndUnvested() public {
        uint64 start = uint64(block.timestamp);
        uint64 end = start + 100 days;

        VirviStreamRetainer retainer = new VirviStreamRetainer(PAYER, RECIPIENT, address(usdc), start, start, end, true);
        vm.prank(PAYER);
        usdc.transfer(address(retainer), 1000 * 1e6);

        vm.warp(start + 25 days);

        vm.prank(ATTACKER);
        vm.expectRevert(VirviStreamRetainer.Unauthorized.selector);
        retainer.cancel();

        uint256 payerBefore = usdc.balanceOf(PAYER);
        vm.prank(PAYER);
        retainer.cancel();

        assertEq(usdc.balanceOf(RECIPIENT), 250 * 1e6);
        assertEq(usdc.balanceOf(PAYER), payerBefore + 750 * 1e6);
        assertTrue(retainer.canceled());

        // Stray ERC-20 tokens sent after cancel can be rescued by payer
        usdc.mint(address(retainer), 50 * 1e6);
        vm.prank(PAYER);
        uint256 rescued = retainer.rescuePostCancel(address(usdc));
        assertEq(rescued, 50 * 1e6);
        assertEq(usdc.balanceOf(PAYER), payerBefore + 800 * 1e6);
    }

    function test_CancelableRetainerCannotBeBlockedByRevertingBeneficiary() public {
        RevertingReceiver badBeneficiary = new RevertingReceiver();
        uint64 start = uint64(block.timestamp);
        uint64 end = start + 100 days;

        VirviStreamRetainer retainer =
            new VirviStreamRetainer{value: 10 ether}(PAYER, address(badBeneficiary), address(0), start, start, end, true);

        vm.warp(start + 40 days);
        uint256 payerBefore = PAYER.balance;

        // Payer can still cancel even though badBeneficiary reverts on receive()
        vm.prank(PAYER);
        retainer.cancel();

        assertTrue(retainer.canceled());
        assertEq(PAYER.balance, payerBefore + 6 ether);
        assertEq(retainer.claimableByBeneficiary(), 4 ether);

        // Payer cannot rescue the beneficiary's reserved claimable balance
        vm.prank(PAYER);
        vm.expectRevert(VirviStreamRetainer.NothingToWithdraw.selector);
        retainer.rescuePostCancel(address(0));

        // Beneficiary can still pull their accrued 4 ether to a working wallet
        badBeneficiary.claimFromRetainer(retainer, SAFE_FALLBACK);
        assertEq(SAFE_FALLBACK.balance, 4 ether);
        assertEq(retainer.claimableByBeneficiary(), 0);
    }

    // ── 2. VirviAutoSwapReceiver ("Receive in USDC") ─────────────────────────

    function test_AutoSwapReceiverBlocksUntrustedMEVAndAllowsOperatorSwapAndRescue() public {
        // Recipient is e.g. an immutable Split contract; OPERATOR is the creator's wallet/Safe
        VirviAutoSwapReceiver swapper =
            new VirviAutoSwapReceiver(RECIPIENT, OPERATOR, address(usdc), address(router), address(wpol), 3000);

        vm.prank(PAYER);
        mana.transfer(address(swapper), 1000 ether);

        // Untrusted third party / MEV bot CANNOT call swapAndForward with low minAmountOut
        vm.prank(ATTACKER);
        vm.expectRevert(VirviAutoSwapReceiver.Unauthorized.selector);
        swapper.swapAndForward(address(mana), 100, 1);

        // Authorized operator rejects zero slippage floor
        vm.prank(OPERATOR);
        vm.expectRevert(VirviAutoSwapReceiver.SlippageTooLow.selector);
        swapper.swapAndForward(address(mana), 0, 0);

        // Authorized operator swaps and funds go strictly to immutable RECIPIENT (not OPERATOR)
        vm.prank(OPERATOR);
        uint256 out = swapper.swapAndForward(address(mana), 0, 490 * 1e6);
        assertEq(out, 500 * 1e6);
        assertEq(usdc.balanceOf(RECIPIENT), 500 * 1e6);
        assertEq(usdc.balanceOf(OPERATOR), 0);

        // forwardTargetToken remains permissionless (no slippage risk)
        usdc.mint(address(swapper), 25 * 1e6);
        vm.prank(ATTACKER);
        swapper.forwardTargetToken();
        assertEq(usdc.balanceOf(RECIPIENT), 525 * 1e6);

        // Rescue is restricted to recipient or operator, and ALWAYS sends to immutable RECIPIENT
        mana.mint(address(swapper), 5 ether);
        vm.prank(ATTACKER);
        vm.expectRevert(VirviAutoSwapReceiver.Unauthorized.selector);
        swapper.rescueToken(address(mana));

        vm.prank(OPERATOR);
        swapper.rescueToken(address(mana));
        assertEq(mana.balanceOf(RECIPIENT), 5 ether);
        assertEq(mana.balanceOf(OPERATOR), 0);
    }

    // ── 3. VirviPrizePool (Verifiable Pre-Funded Event Prize Vault) ──────────

    function test_PrizePoolFunderLockAndWinnerPayoutWithRevertingFallback() public {
        uint64 deadline = uint64(block.timestamp + 14 days);
        VirviPrizePool pool = new VirviPrizePool(PAYER, PAYER, address(usdc), deadline, keccak256("event-123"));

        vm.startPrank(PAYER);
        usdc.approve(address(pool), 1000 * 1e6);
        pool.fund(1000 * 1e6);

        // Funder cannot refund before deadline
        vm.expectRevert(VirviPrizePool.RefundLockedUntilDeadline.selector);
        pool.refundUnclaimed();
        vm.stopPrank();

        // Stray token rescue works for non-prize tokens, blocked for prize token
        mana.mint(address(pool), 10 ether);
        vm.prank(PAYER);
        vm.expectRevert(VirviPrizePool.CannotRescuePrizeToken.selector);
        pool.rescueStrayToken(address(usdc));

        vm.prank(PAYER);
        pool.rescueStrayToken(address(mana));
        assertEq(mana.balanceOf(PAYER), 100_010 ether);

        address[] memory winners = new address[](2);
        winners[0] = WINNER_1;
        winners[1] = WINNER_2;
        uint256[] memory amounts = new uint256[](2);
        amounts[0] = 600 * 1e6;
        amounts[1] = 250 * 1e6;

        vm.prank(ATTACKER);
        vm.expectRevert(VirviPrizePool.Unauthorized.selector);
        pool.awardWinners(winners, amounts);

        vm.prank(PAYER);
        pool.awardWinners(winners, amounts);
        assertEq(usdc.balanceOf(WINNER_1), 600 * 1e6);
        assertEq(usdc.balanceOf(WINNER_2), 250 * 1e6);
        assertEq(pool.totalAwarded(), 850 * 1e6);
        assertEq(pool.prizeBalance(), 150 * 1e6);

        // After deadline, funder recovers unallocated 150 USDC, closing pool
        vm.warp(deadline + 1);
        uint256 funderBefore = usdc.balanceOf(PAYER);
        vm.prank(PAYER);
        pool.refundUnclaimed();
        assertEq(usdc.balanceOf(PAYER), funderBefore + 150 * 1e6);

        // Cannot award or refund again after refunded
        vm.prank(PAYER);
        vm.expectRevert(VirviPrizePool.AlreadyRefunded.selector);
        pool.refundUnclaimed();
    }

    function test_PrizePoolNativeBatchDoesNotDoSOnRevertingWinner() public {
        RevertingReceiver badWinner = new RevertingReceiver();
        uint64 deadline = uint64(block.timestamp + 14 days);
        VirviPrizePool pool = new VirviPrizePool{value: 5 ether}(PAYER, PAYER, address(0), deadline, keccak256("ev-native"));

        address[] memory winners = new address[](2);
        winners[0] = address(badWinner);
        winners[1] = WINNER_1;
        uint256[] memory amounts = new uint256[](2);
        amounts[0] = 2 ether;
        amounts[1] = 2 ether;

        vm.prank(PAYER);
        pool.awardWinners(winners, amounts);

        // Good winner got paid immediately; bad winner's prize is safely parked and excluded from prizeBalance
        assertEq(WINNER_1.balance, 2 ether);
        assertEq(pool.pendingPrizes(address(badWinner)), 2 ether);
        assertEq(pool.prizeBalance(), 1 ether);

        // Funder refund after deadline ONLY refunds the 1 ether unallocated balance, preserving pending prize
        vm.warp(deadline + 1);
        uint256 funderBefore = PAYER.balance;
        vm.prank(PAYER);
        pool.refundUnclaimed();
        assertEq(PAYER.balance, funderBefore + 1 ether);

        // Bad winner claims deferred 2 ether to a working wallet
        badWinner.claimFromPrizePool(pool, SAFE_FALLBACK);
        assertEq(SAFE_FALLBACK.balance, 2 ether);
        assertEq(pool.pendingPrizes(address(badWinner)), 0);
    }

    // ── 4. VirviMilestoneEscrow (Commission Milestones & Dispute Safety) ─────

    function test_MilestoneEscrowReleaseAndDustImmuneArbiterDispute() public {
        uint256[] memory milestones = new uint256[](3);
        milestones[0] = 250 * 1e6;
        milestones[1] = 500 * 1e6;
        milestones[2] = 250 * 1e6;

        VirviMilestoneEscrow escrow =
            new VirviMilestoneEscrow(PAYER, RECIPIENT, ARBITER, address(usdc), milestones, uint64(block.timestamp + 60 days));

        vm.startPrank(PAYER);
        usdc.approve(address(escrow), 1000 * 1e6);
        escrow.fund(1000 * 1e6);
        escrow.releaseMilestone(0);
        assertEq(usdc.balanceOf(RECIPIENT), 250 * 1e6);

        vm.expectRevert(VirviMilestoneEscrow.AlreadyReleased.selector);
        escrow.releaseMilestone(0);
        vm.stopPrank();

        vm.prank(RECIPIENT);
        escrow.raiseDispute();
        assertTrue(escrow.disputed());

        vm.prank(PAYER);
        vm.expectRevert(VirviMilestoneEscrow.EscrowDisputed.selector);
        escrow.releaseMilestone(1);

        // Attacker tries to dust-grief resolveDispute with +1 wei direct ERC-20 transfer
        usdc.mint(address(escrow), 1);

        vm.prank(ATTACKER);
        vm.expectRevert(VirviMilestoneEscrow.Unauthorized.selector);
        escrow.resolveDispute(500 * 1e6, 250 * 1e6);

        // Arbiter's resolution STILL SUCCEEDS despite the +1 wei dust front-run!
        uint256 clientBefore = usdc.balanceOf(PAYER);
        vm.prank(ARBITER);
        escrow.resolveDispute(500 * 1e6, 250 * 1e6);
        assertEq(usdc.balanceOf(RECIPIENT), 750 * 1e6);
        assertEq(usdc.balanceOf(PAYER), clientBefore + 250 * 1e6 + 1);
        assertTrue(escrow.resolved());
    }

    function test_MilestoneEscrowRevertingPartyDoesNotBlockDisputeAndTimeoutWorks() public {
        RevertingReceiver badClient = new RevertingReceiver();
        uint256[] memory milestones = new uint256[](1);
        milestones[0] = 4 ether;

        VirviMilestoneEscrow escrow = new VirviMilestoneEscrow{value: 4 ether}(
            address(badClient), RECIPIENT, ARBITER, address(0), milestones, 0
        );
        vm.prank(RECIPIENT);
        escrow.raiseDispute();

        // Even though client reverts on native receive, arbiter resolves cleanly and provider gets paid immediately
        uint256 providerBefore = RECIPIENT.balance;
        vm.prank(ARBITER);
        escrow.resolveDispute(3 ether, 1 ether);
        assertEq(RECIPIENT.balance, providerBefore + 3 ether);
        assertEq(escrow.claimable(address(badClient)), 1 ether);

        badClient.claimFromEscrow(escrow, SAFE_FALLBACK);
        assertEq(SAFE_FALLBACK.balance, 1 ether);

        // Bilateral escrow timeout safety valve prevents permanent lockup
        uint64 valve = uint64(block.timestamp + 30 days);
        VirviMilestoneEscrow bilateral =
            new VirviMilestoneEscrow{value: 2 ether}(PAYER, RECIPIENT, address(0), address(0), milestones, valve);

        vm.prank(PAYER);
        vm.expectRevert(VirviMilestoneEscrow.TimeoutNotReached.selector);
        bilateral.reclaimAfterTimeout();

        vm.warp(valve + 1);
        uint256 payerBefore = PAYER.balance;
        vm.prank(PAYER);
        bilateral.reclaimAfterTimeout();
        assertEq(PAYER.balance, payerBefore + 2 ether);
        assertTrue(bilateral.resolved());
    }
}
