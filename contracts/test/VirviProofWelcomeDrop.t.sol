// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {StdInvariant} from "forge-std/StdInvariant.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {VirviProofWelcomeDrop} from "../src/VirviProofWelcomeDrop.sol";
import {DeployProofWelcomeDrop} from "../script/DeployProofWelcomeDrop.s.sol";

contract MockMana is ERC20 {
    constructor() ERC20("Decentraland MANA", "MANA") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

contract MockStrayToken is ERC20 {
    constructor() ERC20("Stray", "STR") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

contract VirviProofWelcomeDropTest is Test {
    VirviProofWelcomeDrop internal drop;
    MockMana internal mana;
    MockStrayToken internal stray;

    address internal owner = makeAddr("owner");
    address internal gasTank = makeAddr("gasTank");
    address internal stranger = makeAddr("stranger");
    uint256 internal signerPk = 0xA11CE;
    address internal signer;

    uint256 internal constant AMOUNT = 100 ether;
    uint256 internal constant MAX_CLAIMS = 50;

    function setUp() public {
        signer = vm.addr(signerPk);
        mana = new MockMana();
        stray = new MockStrayToken();
        drop = new VirviProofWelcomeDrop(owner, address(mana), signer, AMOUNT, MAX_CLAIMS);
        mana.mint(address(drop), AMOUNT * MAX_CLAIMS);
    }

    function _sign(
        VirviProofWelcomeDrop target,
        uint256 pk,
        address wallet,
        bytes32 accountRef,
        uint256 deadline
    ) internal view returns (bytes memory) {
        bytes32 digest = target.claimDigest(wallet, accountRef, deadline);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, digest);
        return abi.encodePacked(r, s, v);
    }

    function test_constructorValidation() public {
        vm.expectRevert(VirviProofWelcomeDrop.ZeroAddress.selector);
        new VirviProofWelcomeDrop(address(0), address(mana), signer, AMOUNT, MAX_CLAIMS);

        vm.expectRevert(VirviProofWelcomeDrop.ZeroAddress.selector);
        new VirviProofWelcomeDrop(owner, address(0), signer, AMOUNT, MAX_CLAIMS);

        vm.expectRevert(VirviProofWelcomeDrop.ZeroAddress.selector);
        new VirviProofWelcomeDrop(owner, address(mana), address(0), AMOUNT, MAX_CLAIMS);

        vm.expectRevert(VirviProofWelcomeDrop.InvalidAmount.selector);
        new VirviProofWelcomeDrop(owner, address(mana), signer, 0, MAX_CLAIMS);

        vm.expectRevert(VirviProofWelcomeDrop.InvalidMaxClaims.selector);
        new VirviProofWelcomeDrop(owner, address(mana), signer, AMOUNT, 0);
    }

    function test_claimPaysWalletViaRelayer() public {
        address recipient = makeAddr("recipient");
        bytes32 accountRef = keccak256("user-1");
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _sign(drop, signerPk, recipient, accountRef, deadline);

        vm.expectEmit(true, true, false, true, address(drop));
        emit VirviProofWelcomeDrop.Claimed(recipient, accountRef);

        vm.prank(gasTank);
        drop.claim(recipient, accountRef, deadline, sig);

        assertEq(mana.balanceOf(recipient), AMOUNT);
        assertEq(mana.balanceOf(gasTank), 0);
        assertEq(drop.claimsPaid(), 1);
        assertEq(drop.claimsLeft(), MAX_CLAIMS - 1);
        assertTrue(drop.walletClaimed(recipient));
        assertTrue(drop.accountClaimed(accountRef));
    }

    function test_claimRejectsZeroWalletAndZeroAccountRef() public {
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sigZeroWallet = _sign(drop, signerPk, address(0), keccak256("u1"), deadline);
        vm.expectRevert(VirviProofWelcomeDrop.ZeroAddress.selector);
        drop.claim(address(0), keccak256("u1"), deadline, sigZeroWallet);

        address recipient = makeAddr("recipient");
        bytes memory sigZeroRef = _sign(drop, signerPk, recipient, bytes32(0), deadline);
        vm.expectRevert(VirviProofWelcomeDrop.InvalidAccountRef.selector);
        drop.claim(recipient, bytes32(0), deadline, sigZeroRef);
    }

    function test_claimRejectsExpiredSignature() public {
        address recipient = makeAddr("recipient");
        bytes32 accountRef = keccak256("user-exp");
        uint256 deadline = block.timestamp + 60;
        bytes memory sig = _sign(drop, signerPk, recipient, accountRef, deadline);

        vm.warp(deadline + 1);
        vm.expectRevert(VirviProofWelcomeDrop.SignatureExpired.selector);
        drop.claim(recipient, accountRef, deadline, sig);
    }

    function test_claimRejectsWrongSignerAndTamperedArgs() public {
        address recipient = makeAddr("recipient");
        address attacker = makeAddr("attacker");
        bytes32 accountRef = keccak256("user-2");
        uint256 deadline = block.timestamp + 1 hours;

        // Wrong signer private key
        bytes memory wrongSig = _sign(drop, 0xBAD, recipient, accountRef, deadline);
        vm.expectRevert(VirviProofWelcomeDrop.InvalidSignature.selector);
        drop.claim(recipient, accountRef, deadline, wrongSig);

        // Valid signature for recipient, submitted with attacker wallet
        bytes memory validSig = _sign(drop, signerPk, recipient, accountRef, deadline);
        vm.expectRevert(VirviProofWelcomeDrop.InvalidSignature.selector);
        drop.claim(attacker, accountRef, deadline, validSig);

        // Tampered accountRef
        vm.expectRevert(VirviProofWelcomeDrop.InvalidSignature.selector);
        drop.claim(recipient, keccak256("user-other"), deadline, validSig);

        // Tampered deadline
        vm.expectRevert(VirviProofWelcomeDrop.InvalidSignature.selector);
        drop.claim(recipient, accountRef, deadline + 1, validSig);
    }

    function test_replayBlockedForSameWalletAndSameAccount() public {
        address walletA = makeAddr("walletA");
        address walletB = makeAddr("walletB");
        bytes32 acctA = keccak256("acctA");
        bytes32 acctB = keccak256("acctB");
        uint256 deadline = block.timestamp + 1 hours;

        bytes memory sig1 = _sign(drop, signerPk, walletA, acctA, deadline);
        drop.claim(walletA, acctA, deadline, sig1);

        // Exact replay
        vm.expectRevert(VirviProofWelcomeDrop.WalletAlreadyClaimed.selector);
        drop.claim(walletA, acctA, deadline, sig1);

        // Same wallet with a fresh accountRef
        bytes memory sigSameWallet = _sign(drop, signerPk, walletA, acctB, deadline);
        vm.expectRevert(VirviProofWelcomeDrop.WalletAlreadyClaimed.selector);
        drop.claim(walletA, acctB, deadline, sigSameWallet);

        // Fresh wallet with the same accountRef
        bytes memory sigSameAcct = _sign(drop, signerPk, walletB, acctA, deadline);
        vm.expectRevert(VirviProofWelcomeDrop.AccountAlreadyClaimed.selector);
        drop.claim(walletB, acctA, deadline, sigSameAcct);
    }

    function test_crossChainAndCrossContractReplayRejected() public {
        address recipient = makeAddr("recipient");
        bytes32 acct = keccak256("acct-xchain");
        uint256 deadline = block.timestamp + 1 hours;

        // Signature signed for chain 80002 (Amoy) cannot replay on chain 137 (Polygon)
        vm.chainId(80002);
        bytes memory amoySig = _sign(drop, signerPk, recipient, acct, deadline);

        vm.chainId(137);
        vm.expectRevert(VirviProofWelcomeDrop.InvalidSignature.selector);
        drop.claim(recipient, acct, deadline, amoySig);

        // Signature signed for a second contract instance cannot replay on the first
        VirviProofWelcomeDrop otherDrop =
            new VirviProofWelcomeDrop(owner, address(mana), signer, AMOUNT, MAX_CLAIMS);
        bytes memory otherSig = _sign(otherDrop, signerPk, recipient, acct, deadline);
        vm.expectRevert(VirviProofWelcomeDrop.InvalidSignature.selector);
        drop.claim(recipient, acct, deadline, otherSig);
    }

    function test_dropStopsAtMaxClaims() public {
        VirviProofWelcomeDrop small =
            new VirviProofWelcomeDrop(owner, address(mana), signer, AMOUNT, 2);
        mana.mint(address(small), AMOUNT * 3); // even if overfunded, cap is maxClaims
        uint256 deadline = block.timestamp + 1 hours;

        for (uint256 i = 1; i <= 2; i++) {
            address w = address(uint160(1000 + i));
            bytes32 a = keccak256(abi.encodePacked("acct", i));
            small.claim(w, a, deadline, _sign(small, signerPk, w, a, deadline));
        }

        assertEq(small.claimsPaid(), 2);
        assertEq(small.claimsLeft(), 0);

        address w3 = address(uint160(1003));
        bytes32 a3 = keccak256("acct3");
        bytes memory sig3 = _sign(small, signerPk, w3, a3, deadline);
        vm.expectRevert(VirviProofWelcomeDrop.DropExhausted.selector);
        small.claim(w3, a3, deadline, sig3);
    }

    function test_ownerControlsPauseSignerWithdrawAndStrayRecovery() public {
        address recipient = makeAddr("recipient");
        bytes32 acct = keccak256("acct-pause");
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _sign(drop, signerPk, recipient, acct, deadline);

        // Non-owner cannot call owner functions
        vm.startPrank(stranger);
        vm.expectRevert(VirviProofWelcomeDrop.Unauthorized.selector);
        drop.pause();
        vm.expectRevert(VirviProofWelcomeDrop.Unauthorized.selector);
        drop.setSigner(stranger);
        vm.expectRevert(VirviProofWelcomeDrop.Unauthorized.selector);
        drop.withdraw(stranger, 1 ether);
        vm.expectRevert(VirviProofWelcomeDrop.Unauthorized.selector);
        drop.recoverStrayToken(address(stray), stranger);
        vm.stopPrank();

        // Pause blocks claims; unpause re-enables
        vm.prank(owner);
        drop.pause();
        vm.expectRevert(VirviProofWelcomeDrop.ContractPaused.selector);
        drop.claim(recipient, acct, deadline, sig);

        vm.prank(owner);
        drop.unpause();

        // Signer rotation invalidates old signer's signatures
        uint256 newPk = 0xB0B;
        address newSigner = vm.addr(newPk);
        vm.prank(owner);
        drop.setSigner(newSigner);

        vm.expectRevert(VirviProofWelcomeDrop.InvalidSignature.selector);
        drop.claim(recipient, acct, deadline, sig);

        bytes memory newSig = _sign(drop, newPk, recipient, acct, deadline);
        drop.claim(recipient, acct, deadline, newSig);
        assertEq(mana.balanceOf(recipient), AMOUNT);

        // Owner withdraw
        address treasury = makeAddr("treasury");
        vm.prank(owner);
        drop.withdraw(treasury, 500 ether);
        assertEq(mana.balanceOf(treasury), 500 ether);

        // Stray ERC-20 recovery works; drop token blocked from stray recovery
        stray.mint(address(drop), 42 ether);
        vm.prank(owner);
        vm.expectRevert(VirviProofWelcomeDrop.CannotRecoverDropToken.selector);
        drop.recoverStrayToken(address(mana), treasury);

        vm.prank(owner);
        uint256 recoveredErc20 = drop.recoverStrayToken(address(stray), treasury);
        assertEq(recoveredErc20, 42 ether);
        assertEq(stray.balanceOf(treasury), 42 ether);

        // Stray native POL recovery
        vm.deal(address(drop), 1 ether);
        vm.prank(owner);
        uint256 recoveredPol = drop.recoverStrayToken(address(0), treasury);
        assertEq(recoveredPol, 1 ether);
        assertEq(treasury.balance, 1 ether);
    }

    function testFuzz_claimValidatesAndPaysExactlyAmountPerClaim(
        address wallet,
        bytes32 accountRef,
        uint64 ttl
    ) public {
        vm.assume(wallet != address(0) && wallet != address(drop));
        vm.assume(accountRef != bytes32(0));
        uint256 deadline = block.timestamp + uint256(ttl);
        bytes memory sig = _sign(drop, signerPk, wallet, accountRef, deadline);

        uint256 balBefore = mana.balanceOf(wallet);
        uint256 dropBefore = mana.balanceOf(address(drop));

        drop.claim(wallet, accountRef, deadline, sig);

        assertEq(mana.balanceOf(wallet) - balBefore, AMOUNT);
        assertEq(dropBefore - mana.balanceOf(address(drop)), AMOUNT);
        assertEq(drop.claimsPaid(), 1);
        assertEq(drop.claimsLeft(), MAX_CLAIMS - 1);
    }

    function test_deployScriptChecksChainAndToken() public {
        DeployProofWelcomeDrop script = new DeployProofWelcomeDrop();

        vm.chainId(80002);
        vm.expectRevert(abi.encodeWithSelector(DeployProofWelcomeDrop.WrongChain.selector, 137, 80002));
        script.deploy(owner, address(mana), signer, AMOUNT, MAX_CLAIMS, 137);

        vm.expectRevert(DeployProofWelcomeDrop.OwnerIsSigner.selector);
        script.deploy(owner, address(mana), owner, AMOUNT, MAX_CLAIMS, 80002);

        vm.chainId(137);
        vm.expectRevert(
            abi.encodeWithSelector(
                DeployProofWelcomeDrop.UnexpectedMainnetToken.selector, script.POLYGON_MANA(), address(mana)
            )
        );
        script.deploy(owner, address(mana), signer, AMOUNT, MAX_CLAIMS, 137);
    }
}

contract WelcomeDropInvariantHandler is Test {
    VirviProofWelcomeDrop public immutable drop;
    MockMana public immutable mana;
    address public immutable owner;
    uint256 public immutable signerPk;

    uint256 public ghostTotalPaid;
    uint256 public ghostTotalWithdrawn;

    constructor(VirviProofWelcomeDrop _drop, MockMana _mana, address _owner, uint256 _signerPk) {
        drop = _drop;
        mana = _mana;
        owner = _owner;
        signerPk = _signerPk;
    }

    function claimFor(uint16 walletSeed, uint16 acctSeed) external {
        address wallet = address(uint160(0x10000 + uint256(walletSeed)));
        bytes32 accountRef = keccak256(abi.encodePacked("inv-acct", acctSeed));
        uint256 deadline = block.timestamp + 1 hours;

        bytes32 digest = drop.claimDigest(wallet, accountRef, deadline);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(signerPk, digest);
        bytes memory sig = abi.encodePacked(r, s, v);

        try drop.claim(wallet, accountRef, deadline, sig) {
            ghostTotalPaid += drop.amountPerClaim();
        } catch {}
    }

    function togglePause() external {
        vm.startPrank(owner);
        if (drop.paused()) drop.unpause();
        else drop.pause();
        vm.stopPrank();
    }
}

contract VirviProofWelcomeDropInvariantTest is StdInvariant, Test {
    VirviProofWelcomeDrop internal drop;
    MockMana internal mana;
    WelcomeDropInvariantHandler internal handler;

    uint256 internal constant INITIAL_FUND = 5_000 ether;
    uint256 internal constant AMOUNT = 100 ether;
    uint256 internal constant MAX_CLAIMS = 50;

    function setUp() public {
        address owner = makeAddr("invOwner");
        uint256 signerPk = 0x51A1E;
        address signer = vm.addr(signerPk);

        mana = new MockMana();
        drop = new VirviProofWelcomeDrop(owner, address(mana), signer, AMOUNT, MAX_CLAIMS);
        mana.mint(address(drop), INITIAL_FUND);

        handler = new WelcomeDropInvariantHandler(drop, mana, owner, signerPk);
        targetContract(address(handler));
    }

    function invariant_claimsWithinCapAndConservationOfMana() public view {
        uint256 paid = drop.claimsPaid();
        assertLe(paid, MAX_CLAIMS);
        assertEq(drop.claimsLeft(), MAX_CLAIMS - paid);
        assertEq(handler.ghostTotalPaid(), paid * AMOUNT);
        assertEq(mana.balanceOf(address(drop)) + handler.ghostTotalPaid(), INITIAL_FUND);
    }
}
