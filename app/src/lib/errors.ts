import {
  BaseError,
  ContractFunctionRevertedError,
  InsufficientFundsError,
  toFunctionSelector,
  UserRejectedRequestError,
  WaitForTransactionReceiptTimeoutError,
} from 'viem'

/** Hints for revert reasons / custom error names the vault and pool are likely to use. Matched case-insensitively. */
/** ContractPaused(), from the QUOTRON token. It is not in our ABIs. */
const TOKEN_PAUSED = toFunctionSelector('ContractPaused()')

const HINTS: [RegExp, string][] = [
  [/whitelist/i, 'This wallet is not on the borrower whitelist yet.'],
  [/oracle|unsafe|stale|circuit/i, 'The price is moving too much right now, so new loans are paused. Try again later.'],
  [/collateralpaused/i, 'Adding collateral is not open right now.'],
  [/collateralcap/i, 'That is above the collateral limit for one wallet in this market.'],
  [/stakingispaused/i, 'New PAWN stakes are paused right now.'],
  [/insufficientstake/i, 'That amount is above your available stake.'],
  [/cooldownnotover/i, 'Your unstake cooldown has not ended yet.'],
  [/nothingcooling/i, 'There is no PAWN in cooldown.'],
  [/nothingtoclaim/i, 'There is nothing to claim right now.'],
  [/paused/i, 'New loans are paused right now.'],
  [/depositcap/i, 'The pool is almost full. Try a smaller amount.'],
  [/globalcap|global.?debt|globaldebtcap/i, 'Inkpawn has reached its lending limit. Try a smaller amount.'],
  [/walletcap|wallet.?debt|walletdebtcap/i, 'This is above the limit for one wallet.'],
  [/cap/i, 'This is above the lending limit.'],
  [/debttoosmall/i, 'The smallest loan is 0.01 ETH.'],
  [/sync_limit/i, 'Too many NFTs would move at once. Try 60 tokens or less at a time.'],
  [/ltv|undercollateral|health/i, 'That would make your loan too big for what you left. Try a smaller amount.'],
  [/insufficientcollateral|nocollateral/i, 'You do not have that much here.'],
  [/insufficientshares/i, 'That is more than you have here.'],
  [/nodebt/i, 'You have no loan to repay.'],
  [/ethtransferfailed/i, 'Your wallet contract refused the ETH transfer.'],
  [/cash|liquidity|insufficient.?assets/i, 'The pool does not have that much free ETH right now.'],
  [/allowance/i, 'Allow Inkpawn to use your tokens first.'],
  [/balance/i, 'Insufficient balance.'],
  [/zero|amount/i, 'Enter a valid amount.'],
]

/** The call never reached the wallet: simulation or gas estimation failed on the site RPC. */
export class TxSimulationError extends Error {
  constructor(cause: unknown) {
    super('Transaction simulation failed.', { cause })
    this.name = 'TxSimulationError'
  }
}

/** Simulation passed, but the wallet could not sign or broadcast through its own RPC. */
export class WalletSendError extends Error {
  constructor(cause: unknown) {
    super('Wallet failed to send the transaction.', { cause })
    this.name = 'WalletSendError'
  }
}

function hint(text: string): string | undefined {
  return HINTS.find(([re]) => re.test(text))?.[1]
}

function errorCode(err: unknown): number | undefined {
  let current: unknown = err
  for (let depth = 0; depth < 6 && current && typeof current === 'object'; depth++) {
    const code = (current as { code?: unknown }).code
    if (typeof code === 'number') return code
    current = (current as { cause?: unknown }).cause
  }
  return undefined
}

function isUnknownRpcError(err: unknown): boolean {
  if (errorCode(err) === -32603) return true
  const text = err instanceof Error ? `${err.name} ${err.message}` : ''
  return /unknown rpc error/i.test(text)
}

/** Turn any wallet / viem / mock error into one readable sentence. */
export function readableError(err: unknown): string {
  if (err instanceof TxSimulationError)
    return `Not sent: the transaction failed simulation first. ${readableError(err.cause)}`
  if (err instanceof WalletSendError) {
    const inner = readableError(err.cause)
    if (/rejected the request/i.test(inner)) return inner
    if (isUnknownRpcError(err.cause))
      return 'Your wallet could not send this through its Ink RPC, so nothing was sent. Try again; if it keeps failing, set the Ink RPC in your wallet to https://rpc-qnd.inkonchain.com.'
    const code = errorCode(err.cause)
    return `Your wallet could not send this, so nothing was sent. ${inner}${code !== undefined ? ` (error ${code})` : ''}`
  }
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
      if (revert.signature === TOKEN_PAUSED) return 'The token is paused by its team, so it cannot be moved right now.'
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
