import {
  BaseError,
  ContractFunctionRevertedError,
  InsufficientFundsError,
  UserRejectedRequestError,
  WaitForTransactionReceiptTimeoutError,
} from 'viem'

/** Hints for revert reasons / custom error names the vault and pool are likely to use. Matched case-insensitively. */
const HINTS: [RegExp, string][] = [
  [/whitelist/i, 'This wallet is not on the borrower whitelist yet.'],
  [/oracle|unsafe|stale|circuit/i, 'The price oracle is not safe right now, so new borrows and collateral withdrawals are paused.'],
  [/paused/i, 'Borrowing is paused by the admin.'],
  [/depositcap/i, 'The pool has reached its deposit cap. Try a smaller amount.'],
  [/globalcap|global.?debt|globaldebtcap/i, 'This would exceed the protocol-wide debt cap.'],
  [/walletcap|wallet.?debt|walletdebtcap/i, 'This would exceed the per-wallet debt cap.'],
  [/cap/i, 'This would exceed a debt cap.'],
  [/debttoosmall/i, 'The smallest loan is 0.01 ETH.'],
  [/sync_limit/i, 'Too many NFTs would move at once. Try 60 WIRED or less at a time.'],
  [/ltv|undercollateral|health/i, 'This would take the position above the maximum LTV.'],
  [/insufficientcollateral|nocollateral/i, 'You do not have that much WIRED in the vault.'],
  [/insufficientshares/i, 'That is more than your supplied balance.'],
  [/nodebt/i, 'You have no debt to repay.'],
  [/ethtransferfailed/i, 'Your wallet contract refused the ETH transfer.'],
  [/cash|liquidity|insufficient.?assets/i, 'The pool does not have enough idle ETH for this right now.'],
  [/allowance/i, 'Approve WIRED for the vault first.'],
  [/balance/i, 'Insufficient balance.'],
  [/zero|amount/i, 'Enter a valid amount.'],
]

function hint(text: string): string | undefined {
  return HINTS.find(([re]) => re.test(text))?.[1]
}

/** Turn any wallet / viem / mock error into one readable sentence. */
export function readableError(err: unknown): string {
  if (err instanceof BaseError) {
    if (err.walk((e) => e instanceof UserRejectedRequestError)) return 'You rejected the request in your wallet.'
    if (err.walk((e) => e instanceof InsufficientFundsError))
      return 'Not enough ETH in your wallet to cover this transaction and gas.'
    if (err.walk((e) => e instanceof WaitForTransactionReceiptTimeoutError))
      return 'Not confirmed yet. It may still go through: check it on the explorer before trying again.'
    const revert = err.walk((e) => e instanceof ContractFunctionRevertedError)
    if (revert instanceof ContractFunctionRevertedError) {
      const name = revert.data?.errorName ?? revert.reason ?? ''
      const h = name ? hint(name) : undefined
      if (h) return h
      if (revert.reason) return `Transaction would fail: ${revert.reason}`
      if (name) return `Transaction would fail: ${name}`
      if (revert.signature) return `Transaction would fail (error ${revert.signature}).`
      return 'Transaction would fail.'
    }
    if (/rejected|denied/i.test(err.message)) return 'You rejected the request in your wallet.'
    return err.shortMessage || err.message
  }
  if (err instanceof Error) {
    if (/rejected|denied/i.test(err.message)) return 'You rejected the request in your wallet.'
    return err.message
  }
  return 'Something went wrong.'
}
