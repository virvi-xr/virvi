// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

interface ISwapRouter02Minimal {
    struct ExactInputSingleParams {
        address tokenIn;
        address tokenOut;
        uint24 fee;
        address recipient;
        uint256 amountIn;
        uint256 amountOutMinimum;
        uint160 sqrtPriceLimitX96;
    }

    function exactInputSingle(ExactInputSingleParams calldata params) external payable returns (uint256 amountOut);
}

interface IWrappedNative {
    function deposit() external payable;
}

/**
 * @title VirviAutoSwapReceiver
 * @notice Immutable, non-custodial auto-swap forwarder ("Receive in USDC").
 *
 * Place this address directly as a wearable beneficiary OR in front of a Virvi Split/Waterfall.
 * Incoming MANA, WETH, or native POL/ETH can be swapped via audited Uniswap V3 SwapRouter02
 * straight into `targetToken` (e.g. USDC) and delivered directly to the immutable `recipient`.
 *
 * Security guarantees:
 * - Zero Virvi admin key, zero Virvi fee, zero upgradeability.
 * - Funds from swaps and rescues ALWAYS go strictly to immutable `recipient`.
 * - `swapAndForward()` is restricted to `recipient` or the immutable `operator` (creator's wallet/Safe)
 *   so untrusted third parties cannot sandwich swaps with a low `minAmountOut` or illiquid fee tier.
 * - `forwardTargetToken()` remains permissionless because it forwards `targetToken` directly without swapping.
 * - `rescueToken()` is callable by `recipient` or `operator` and forwards unswappable tokens strictly
 *   to `recipient`, preventing permanent lockup when `recipient` is an immutable Split/Waterfall contract.
 */
contract VirviAutoSwapReceiver is ReentrancyGuard {
    using SafeERC20 for IERC20;

    address public immutable recipient;
    address public immutable operator;
    address public immutable targetToken;
    address public immutable swapRouter;
    address public immutable wrappedNative;
    uint24 public immutable defaultPoolFee;

    event SwappedAndForwarded(
        address indexed inputToken,
        uint256 amountIn,
        address indexed outputToken,
        uint256 amountOut,
        address indexed recipient
    );
    event TargetForwarded(address indexed token, uint256 amount, address indexed recipient);
    event Rescued(address indexed token, uint256 amount, address indexed recipient);

    error ZeroAddress();
    error InvalidFeeTier();
    error NothingToForward();
    error SlippageTooLow();
    error Unauthorized();
    error NativeTransferFailed();

    constructor(
        address _recipient,
        address _operator,
        address _targetToken,
        address _swapRouter,
        address _wrappedNative,
        uint24 _defaultPoolFee
    ) {
        if (
            _recipient == address(0) ||
            _targetToken == address(0) ||
            _swapRouter == address(0) ||
            _wrappedNative == address(0)
        ) revert ZeroAddress();
        if (_defaultPoolFee != 100 && _defaultPoolFee != 500 && _defaultPoolFee != 3000 && _defaultPoolFee != 10000) {
            revert InvalidFeeTier();
        }
        recipient = _recipient;
        operator = _operator == address(0) ? _recipient : _operator;
        targetToken = _targetToken;
        swapRouter = _swapRouter;
        wrappedNative = _wrappedNative;
        defaultPoolFee = _defaultPoolFee;
    }

    receive() external payable {}

    modifier onlyAuthorized() {
        if (msg.sender != recipient && msg.sender != operator) revert Unauthorized();
        _;
    }

    /** @notice Permissionlessly forwards any balance already held in `targetToken` straight to `recipient`. */
    function forwardTargetToken() external nonReentrant returns (uint256 amount) {
        amount = IERC20(targetToken).balanceOf(address(this));
        if (amount == 0) revert NothingToForward();
        IERC20(targetToken).safeTransfer(recipient, amount);
        emit TargetForwarded(targetToken, amount, recipient);
    }

    /**
     * @notice Swaps the full balance of `inputToken` (or address(0) for native POL/ETH) into `targetToken`
     *         via Uniswap V3 SwapRouter02, sending output strictly to `recipient`.
     *         Restricted to `recipient` or `operator` to prevent MEV sandwich draining via caller-chosen slippage/pool.
     * @param inputToken ERC-20 address or address(0) for native currency.
     * @param poolFee Uniswap V3 pool fee tier (0 uses defaultPoolFee).
     * @param minAmountOut Mandatory non-zero slippage protection floor in `targetToken` units.
     */
    function swapAndForward(
        address inputToken,
        uint24 poolFee,
        uint256 minAmountOut
    ) external onlyAuthorized nonReentrant returns (uint256 amountOut) {
        if (minAmountOut == 0) revert SlippageTooLow();

        uint24 fee = poolFee == 0 ? defaultPoolFee : poolFee;
        if (fee != 100 && fee != 500 && fee != 3000 && fee != 10000) revert InvalidFeeTier();

        address tokenIn = inputToken;
        uint256 amountIn;

        if (inputToken == address(0)) {
            uint256 nativeBal = address(this).balance;
            if (nativeBal == 0) revert NothingToForward();
            IWrappedNative(wrappedNative).deposit{value: nativeBal}();
            tokenIn = wrappedNative;
            amountIn = IERC20(wrappedNative).balanceOf(address(this));
            if (wrappedNative == targetToken) {
                if (amountIn < minAmountOut) revert SlippageTooLow();
                IERC20(targetToken).safeTransfer(recipient, amountIn);
                emit TargetForwarded(targetToken, amountIn, recipient);
                return amountIn;
            }
        } else {
            if (inputToken == targetToken) {
                amountOut = IERC20(targetToken).balanceOf(address(this));
                if (amountOut == 0) revert NothingToForward();
                if (amountOut < minAmountOut) revert SlippageTooLow();
                IERC20(targetToken).safeTransfer(recipient, amountOut);
                emit TargetForwarded(targetToken, amountOut, recipient);
                return amountOut;
            }
            amountIn = IERC20(inputToken).balanceOf(address(this));
            if (amountIn == 0) revert NothingToForward();
        }

        IERC20(tokenIn).forceApprove(swapRouter, amountIn);
        amountOut = ISwapRouter02Minimal(swapRouter).exactInputSingle(
            ISwapRouter02Minimal.ExactInputSingleParams({
                tokenIn: tokenIn,
                tokenOut: targetToken,
                fee: fee,
                recipient: recipient,
                amountIn: amountIn,
                amountOutMinimum: minAmountOut,
                sqrtPriceLimitX96: 0
            })
        );
        IERC20(tokenIn).forceApprove(swapRouter, 0);

        emit SwappedAndForwarded(inputToken, amountIn, targetToken, amountOut, recipient);
    }

    /**
     * @notice Escape hatch for tokens without a Uniswap V3 pool.
     *         Callable by `recipient` or `operator`; funds ALWAYS go strictly to immutable `recipient`.
     */
    function rescueToken(address tokenAddr) external onlyAuthorized nonReentrant {
        if (tokenAddr == address(0)) {
            uint256 bal = address(this).balance;
            if (bal == 0) revert NothingToForward();
            (bool ok,) = payable(recipient).call{value: bal}("");
            if (!ok) revert NativeTransferFailed();
            emit Rescued(address(0), bal, recipient);
        } else {
            uint256 bal = IERC20(tokenAddr).balanceOf(address(this));
            if (bal == 0) revert NothingToForward();
            IERC20(tokenAddr).safeTransfer(recipient, bal);
            emit Rescued(tokenAddr, bal, recipient);
        }
    }
}
