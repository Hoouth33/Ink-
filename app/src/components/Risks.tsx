import { useProtocol } from '../data/ProtocolProvider'
import { fmtBps, fmtEth } from '../lib/format'

/** Plain-language risks for lenders and borrowers. Keep in step with docs/DESIGN.md. */
export function Risks() {
  const { snapshot } = useProtocol()
  const vault = snapshot?.vault
  return (
    <section className="card prose">
      <h2>Risks</h2>
      <p>
        Inkpawn is experimental. <strong>No outside firm has audited it.</strong> Only use money you can afford to lose
        completely.
      </p>
      <h3>If you lend ETH</h3>
      <ul>
        <li>
          <strong>You can lose part or all of your deposit.</strong> Loans are backed by WIRED, which is volatile and
          trades in one small market. If its price falls too fast, selling the collateral may not cover the debt, and the
          loss is shared by all lenders.
        </li>
        <li>You may have to wait to withdraw. When most of the ETH is lent out, withdrawals depend on repayments.</li>
        <li>The interest rate changes all the time and can be zero when nobody borrows.</li>
      </ul>
      <h3>If you borrow against WIRED</h3>
      <ul>
        <li>
          <strong>Liquidation sells all of your WIRED, not only a part.</strong> It can happen once your debt passes{' '}
          {vault ? fmtBps(vault.liquidationLtvBps, 0) : 'the liquidation limit'} of your collateral's value. The caller
          earns {vault ? fmtBps(vault.liquidationRewardBps, 0) : 'a share'} of the debt repaid. Anything left after the
          debt and reward goes back to you.
        </li>
        <li>Your debt grows with interest every second, so your position gets riskier even if the price does not move.</li>
        <li>
          Depositing dissolves your unactivated WIRED NFTs. The ones you get back may have different artwork. Activated
          NFTs are not supported.
        </li>
        <li>You cannot withdraw collateral while you have debt and the price feed is not safe.</li>
      </ul>
      <h3>For everyone</h3>
      <ul>
        <li>
          <strong>The team can change the contracts.</strong> The pool and the vault can be upgraded, and limits can be
          changed or borrowing paused, by a wallet that needs the approval of all three of its owners. There is no
          waiting period.
        </li>
        <li>
          <strong>The WIRED price can be pushed on purpose.</strong> The market is small. Someone with a lot of WIRED can hold
          the price down for about half an hour and cause real liquidations. The low limits make this unprofitable, not
          impossible.
        </li>
        <li>
          WIRED is made by another team, which can change its token contract and the fee of its market. That could hurt your
          collateral, so using Inkpawn also means trusting them.
        </li>
        <li>
          Prices come from one Uniswap pool. They must be recorded regularly, and liquidations need someone to run them. If
          that stops for 10 minutes, borrowing and liquidations pause for at least 30 minutes, and may come too late.
        </li>
        <li>
          The limits are small on purpose
          {snapshot && vault
            ? `: ${fmtEth(snapshot.pool.depositCap, 2)} in deposits, ${fmtEth(vault.globalDebtCap, 2)} in loans and ${fmtEth(vault.walletDebtCap, 2)} per wallet`
            : ''}
          .
        </li>
      </ul>
    </section>
  )
}
