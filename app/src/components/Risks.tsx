import { useMarkets } from '../data/ProtocolProvider'
import { fmtBps, fmtEth } from '../lib/format'

/** Plain-language risks for lenders and borrowers. Keep in step with docs/DESIGN.md. */
export function Risks() {
  const markets = useMarkets()
  const names = markets.map((m) => m.market.symbol).join(' or ')
  return (
    <section className="prose">
      <h1>Risks</h1>
      <p>
        InkVault is experimental. <strong>No outside firm has audited it.</strong> Only use money you can afford to lose
        completely.
      </p>
      <h2>If you lend ETH</h2>
      <ul>
        <li>
          <strong>You can lose part or all of your deposit.</strong> Loans are backed by {names}. These tokens are volatile, and each trades in
          one small market. If its price falls too fast, selling the collateral may not cover the debt, and the
          loss falls on the lenders who are still in the pool. Those who take their ETH out first avoid it.
        </li>
        <li>You may have to wait to withdraw. When most of the ETH is lent out, withdrawals depend on repayments.</li>
        <li>The interest rate changes all the time and can be zero when nobody borrows.</li>
      </ul>
      <h2>If you borrow</h2>
      <ul>
        <li>
          <strong>Liquidation sells everything you left, not only a part.</strong> It can happen once your debt passes
          the limit of that token, shown below. The caller earns a share of the debt repaid. Anything left after the debt
          and reward goes back to you.
        </li>
        <li>
          The interest rate is not fixed. It can reach 100% a year when most of the ETH is lent out, for example because
          lenders took theirs out. At that rate a loan can be liquidated within months without any fall in price.
        </li>
        <li>Your debt grows with interest every second, so your position gets riskier even if the price does not move.</li>
        <li>
          Leaving tokens makes the NFTs that come with them disappear. The ones you get back may have different artwork.
          Activated or hardwired NFTs cannot be used.
        </li>
        <li>You cannot withdraw collateral while you have debt and the price feed is not safe.</li>
      </ul>
      <h2>For everyone</h2>
      <ul>
        <li>
          <strong>The team can change the contracts.</strong> The pool and the vault can be upgraded, and limits can be
          changed or borrowing paused, by a wallet that needs the approval of all three of its owners. There is no
          waiting period. That includes the liquidation limit of loans that are already open.
        </li>
        <li>
          <strong>Prices can be pushed on purpose.</strong> The markets are small. Someone with a lot of the token can hold
          the price down for about half an hour and cause real liquidations. The low limits make this unprofitable, not
          impossible.
        </li>
        <li>
          Each price comes from a single market. They must be recorded regularly, and liquidations need someone to run them. If
          that stops for 10 minutes, borrowing and liquidations pause for at least 30 minutes, and may come too late.
        </li>
        <li>The limits are small on purpose, because they are what makes attacks unprofitable.</li>
      </ul>
      {markets.map(({ market, snapshot }) => (
        <div key={market.id}>
          <h2>Only for {market.symbol}</h2>
          <ul>
            <li>{market.risks.lend}</li>
            {market.risks.borrow !== market.risks.lend && !market.risks.lend.startsWith(market.risks.borrow.slice(0, -1)) && <li>{market.risks.borrow}</li>}
            {snapshot && (
              <li>
                A loan can be liquidated above {fmtBps(snapshot.vault.liquidationLtvBps, 0)} of the value of the {market.symbol}, and
                the caller earns {fmtBps(snapshot.vault.liquidationRewardBps, 0)} of the debt repaid.
              </li>
            )}
            {snapshot && (
              <li>
                Limits: {fmtEth(snapshot.pool.depositCap, 2)} in deposits, {fmtEth(snapshot.vault.globalDebtCap, 2)} in loans and{' '}
                {fmtEth(snapshot.vault.walletDebtCap, 2)} per wallet.
              </li>
            )}
          </ul>
        </div>
      ))}
      {markets.length > 1 && <p>Each token has its own pool. A loss in one never reaches the people who lend to the other.</p>}
    </section>
  )
}
