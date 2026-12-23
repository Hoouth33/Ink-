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
  [/oracle|unsafe|stale|circuit/i, 'The WIRED price is moving too much right now, so new loans are paused. Try again later.'],
  [/collateralpaused/i, 'Adding WIRED is not open right now.'],
  [/paused/i, 'New loans are paused right now.'],
  [/depositcap/i, 'The pool is almost full. Try a smaller amount.'],
  [/globalcap|global.?debt|globaldebtcap/i, 'InkVault has reached its lending limit. Try a smaller amount.'],
  [/walletcap|wallet.?debt|walletdebtcap/i, 'This is above the limit for one wallet.'],
  [/cap/i, 'This is above the lending limit.'],
  [/debttoosmall/i, 'The smallest loan is 0.01 ETH.'],
  [/sync_limit/i, 'Too many NFTs would move at once. Try 60 WIRED or less at a time.'],
  [/ltv|undercollateral|health/i, 'That would make your loan too big for the WIRED you left. Try a smaller amount.'],
  [/insufficientcollateral|nocollateral/i, 'You do not have that much WIRED here.'],
  [/insufficientshares/i, 'That is more than you have here.'],
  [/nodebt/i, 'You have no loan to repay.'],
  [/ethtransferfailed/i, 'Your wallet contract refused the ETH transfer.'],
  [/cash|liquidity|insufficient.?assets/i, 'The pool does not have that much free ETH right now.'],
  [/allowance/i, 'Allow InkVault to use your WIRED first.'],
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
