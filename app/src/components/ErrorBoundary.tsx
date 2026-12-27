import { Component, type ReactNode } from 'react'

/** Last resort: a crash anywhere shows this instead of a blank page. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  render() {
    if (!this.state.failed) return this.props.children
    return (
      <div className="wide crash">
        <h1>This page stopped working</h1>
        <p>
          Your funds are not affected. If you just approved something in your wallet, check there whether it went through
          before trying again.
        </p>
        <button className="btn" onClick={() => window.location.reload()}>
          Reload the page
        </button>
      </div>
    )
  }
}
