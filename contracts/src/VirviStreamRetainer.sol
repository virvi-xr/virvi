// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

/**
 * @title VirviStreamRetainer
 * @notice Non-custodial linear vesting & cancelable streaming retainer vault for metaverse studios,
 *         scene maintainers, resident DJs, and creator teams.
 *
 * Security guarantees:
 * - Zero Virvi admin key, zero Virvi fee, zero upgradeability.
 * - Supports both ERC-20 tokens (MANA, USDC, WETH) and native currency (token == address(0)).
 * - When `cancelable == false`, behaves as an immutable linear vesting vault (nobody can cancel).
 * - When `cancelable == true`, `payer` can cancel at any time: accrued funds up to `block.timestamp`
 *   are pushed to `beneficiary` (or parked in `claimableByBeneficiary` if the transfer fails, preventing
 *   a reverting contract or blacklisted wallet from blocking cancellation), and unvested funds return to `payer`.
 * - After cancellation, `payer` can rescue stray tokens sent to the vault without touching `claimableByBeneficiary`.
 */
contract VirviStreamRetainer is ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 private constant PUSH_GAS_CAP = 50_000;

    address public immutable payer;
    address public immutable beneficiary;
    address public immutable token; // address(0) for native POL/ETH
    uint64 public immutable startTime;
    uint64 public immutable cliffTime;
    uint64 public immutable endTime;
    bool public immutable cancelable;

    uint256 public totalDeposited;
    uint256 public totalWithdrawn;
    uint256 public claimableByBeneficiary;
    bool public canceled;
    uint64 public canceledAt;

    event Funded(address indexed from, uint256 amount);
    event Withdrawn(address indexed beneficiary, uint256 amount);
    event Canceled(address indexed payer, uint256 paidToBeneficiary, uint256 refundedToPayer, uint64 timestamp);
    event BeneficiaryPayoutDeferred(address indexed beneficiary, uint256 amount);
    event DeferredClaimed(address indexed to, uint256 amount);
    event PostCancelRescued(address indexed strayToken, address indexed payer, uint256 amount);

    error ZeroAddress();
    error InvalidSchedule();
    error Unauthorized();
    error AlreadyCanceled();
    error NotCanceled();
    error NotCancelable();
    error NothingToWithdraw();
    error InvalidValue();
    error NativeTransferFailed();
    error OnlySelf();

    constructor(
        address _payer,
        address _beneficiary,
        address _token,
        uint64 _startTime,
        uint64 _cliffTime,
        uint64 _endTime,
        bool _cancelable
    ) payable {
        if (_payer == address(0) || _beneficiary == address(0)) revert ZeroAddress();
        if (_endTime <= _startTime || _cliffTime < _startTime || _cliffTime > _endTime) revert InvalidSchedule();

        payer = _payer;
        beneficiary = _beneficiary;
        token = _token;
        startTime = _startTime;
        cliffTime = _cliffTime;
        endTime = _endTime;
        cancelable = _cancelable;

        if (msg.value > 0) {
            if (_token != address(0)) revert InvalidValue();
            totalDeposited = msg.value;
            emit Funded(msg.sender, msg.value);
        }
    }

    receive() external payable {
        if (token != address(0) || canceled || msg.value == 0) revert InvalidValue();
        totalDeposited += msg.value;
        emit Funded(msg.sender, msg.value);
    }

    /** @notice Fund or top up the stream/vesting vault. Anyone can top up an active stream. */
    function fund(uint256 amount) external payable nonReentrant {
        if (canceled) revert AlreadyCanceled();
        if (token == address(0)) {
            if (msg.value == 0 || msg.value != amount) revert InvalidValue();
            totalDeposited += msg.value;
            emit Funded(msg.sender, msg.value);
        } else {
            if (msg.value != 0 || amount == 0) revert InvalidValue();
            uint256 beforeBal = IERC20(token).balanceOf(address(this));
            IERC20(token).safeTransferFrom(msg.sender, address(this), amount);
            uint256 received = IERC20(token).balanceOf(address(this)) - beforeBal;
            if (received < 1) revert InvalidValue();
            totalDeposited += received;
            emit Funded(msg.sender, received);
        }
    }

    /** @notice Syncs any tokens sent directly via ERC-20 transfer() to this contract address. */
    function syncDirectDeposits() public {
        if (canceled) return;
        uint256 liveBal = _liveBalance();
        uint256 accountedBal = totalDeposited > totalWithdrawn ? totalDeposited - totalWithdrawn : 0;
        if (liveBal > accountedBal) {
            uint256 extra = liveBal - accountedBal;
            totalDeposited += extra;
            emit Funded(address(this), extra);
        }
    }

    /** @notice Total cumulative amount vested for `beneficiary` at `timestamp`. */
    function vestedAt(uint64 timestamp) public view returns (uint256) {
        if (canceled) return totalWithdrawn;
        uint256 effectiveTotal = totalDeposited;
        uint256 liveBal = _liveBalance();
        uint256 accountedBal = totalDeposited > totalWithdrawn ? totalDeposited - totalWithdrawn : 0;
        if (liveBal > accountedBal) {
            effectiveTotal += (liveBal - accountedBal);
        }
        if (timestamp < cliffTime) return 0;
        if (timestamp >= endTime) return effectiveTotal;
        return Math.mulDiv(effectiveTotal, uint256(timestamp - startTime), uint256(endTime - startTime));
    }

    /** @notice Amount currently withdrawable by `beneficiary`. */
    function withdrawableAmount() public view returns (uint256) {
        if (canceled) return claimableByBeneficiary;
        uint256 vested = vestedAt(uint64(block.timestamp));
        uint256 owed = vested > totalWithdrawn ? vested - totalWithdrawn : 0;
        uint256 liveBal = _liveBalance();
        return owed > liveBal ? liveBal : owed;
    }

    /** @notice Permissionless release: anyone (beneficiary or Virvi Auto-Distribute) can push vested funds to `beneficiary`. */
    function withdraw() external nonReentrant returns (uint256 amount) {
        if (canceled) {
            amount = claimableByBeneficiary;
            if (amount == 0) revert NothingToWithdraw();
            claimableByBeneficiary = 0;
            _payout(beneficiary, amount);
            emit DeferredClaimed(beneficiary, amount);
            return amount;
        }
        syncDirectDeposits();
        amount = withdrawableAmount();
        if (amount < 1) revert NothingToWithdraw();
        totalWithdrawn += amount;
        _payout(beneficiary, amount);
        emit Withdrawn(beneficiary, amount);
    }

    /**
     * @notice Allows `beneficiary` to pull deferred post-cancel funds to a chosen destination wallet
     *         (e.g. if `beneficiary` is a contract without receive() or was blacklisted by the token).
     */
    function claimDeferredTo(address to) external nonReentrant returns (uint256 amount) {
        if (msg.sender != beneficiary) revert Unauthorized();
        if (to == address(0)) revert ZeroAddress();
        amount = claimableByBeneficiary;
        if (amount == 0) revert NothingToWithdraw();
        claimableByBeneficiary = 0;
        _payout(to, amount);
        emit DeferredClaimed(to, amount);
    }

    /** @notice Payer-only cancellation for cancelable retainers. Settles accrued balance to beneficiary and refunds unvested remainder. */
    function cancel() external nonReentrant {
        if (!cancelable) revert NotCancelable();
        if (msg.sender != payer) revert Unauthorized();
        if (canceled) revert AlreadyCanceled();

        syncDirectDeposits();
        uint256 liveBal = _liveBalance();
        uint256 owedToBeneficiary = withdrawableAmount();
        if (owedToBeneficiary > liveBal) owedToBeneficiary = liveBal;
        uint256 refundToPayer = liveBal - owedToBeneficiary;

        canceled = true;
        canceledAt = uint64(block.timestamp);
        totalWithdrawn += owedToBeneficiary;

        if (owedToBeneficiary > 0) {
            if (!_tryPayout(beneficiary, owedToBeneficiary)) {
                claimableByBeneficiary += owedToBeneficiary;
                emit BeneficiaryPayoutDeferred(beneficiary, owedToBeneficiary);
            }
        }
        if (refundToPayer > 0) {
            _payout(payer, refundToPayer);
        }

        emit Canceled(payer, owedToBeneficiary, refundToPayer, canceledAt);
    }

    /**
     * @notice Payer-only recovery for stray tokens sent after cancellation (e.g. from an upstream Split).
     *         Strictly preserves `claimableByBeneficiary` for the stream token.
     */
    function rescuePostCancel(address strayToken) external nonReentrant returns (uint256 amount) {
        if (msg.sender != payer) revert Unauthorized();
        if (!canceled) revert NotCanceled();

        if (strayToken == address(0)) {
            uint256 bal = address(this).balance;
            uint256 reserved = token == address(0) ? claimableByBeneficiary : 0;
            if (bal <= reserved) revert NothingToWithdraw();
            amount = bal - reserved;
            (bool ok,) = payable(payer).call{value: amount}("");
            if (!ok) revert NativeTransferFailed();
        } else {
            uint256 bal = IERC20(strayToken).balanceOf(address(this));
            uint256 reserved = strayToken == token ? claimableByBeneficiary : 0;
            if (bal <= reserved) revert NothingToWithdraw();
            amount = bal - reserved;
            IERC20(strayToken).safeTransfer(payer, amount);
        }
        emit PostCancelRescued(strayToken, payer, amount);
    }

    /** @notice Self-only ERC-20 transfer helper so `cancel()` can safely catch reverting/blacklisted transfers. */
    function _guardedSafeTransfer(address to, uint256 amount) external {
        if (msg.sender != address(this)) revert OnlySelf();
        IERC20(token).safeTransfer(to, amount);
    }

    function _liveBalance() internal view returns (uint256) {
        return token == address(0) ? address(this).balance : IERC20(token).balanceOf(address(this));
    }

    function _tryPayout(address to, uint256 amount) internal returns (bool ok) {
        if (token == address(0)) {
            // Inline assembly call copies 0 returndata bytes (return-bomb immune); called only for immutable beneficiary
            assembly {
                ok := call(PUSH_GAS_CAP, to, amount, 0, 0, 0, 0)
            }
            return ok;
        }
        try this._guardedSafeTransfer(to, amount) {
            return true;
        } catch {
            return false;
        }
    }

    function _payout(address to, uint256 amount) internal {
        if (token == address(0)) {
            (bool ok,) = payable(to).call{value: amount}("");
            if (!ok) revert NativeTransferFailed();
        } else {
            IERC20(token).safeTransfer(to, amount);
        }
    }
}
