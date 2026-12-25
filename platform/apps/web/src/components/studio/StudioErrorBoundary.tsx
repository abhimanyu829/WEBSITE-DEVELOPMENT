"use client";

import { Component, type ErrorInfo, type ReactNode } from "react";

interface Props {
  region: string;
  children: ReactNode;
}

interface State {
  hasError: boolean;
  message: string;
}

/** Per-region Studio error boundary so one failing panel never blanks the whole workspace. */
export class StudioErrorBoundary extends Component<Props, State> {
  override state: State = { hasError: false, message: "" };

  static getDerivedStateFromError(error: unknown): State {
    return { hasError: true, message: error instanceof Error ? error.message.slice(0, 200) : "Unexpected error" };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    void error;
    void info;
  }

  override render() {
    if (this.state.hasError) {
      return (
        <div className="glass-card" role="alert">
          <h3 style={{ marginTop: 0 }}>{this.props.region} failed to load</h3>
          <p className="muted" style={{ fontSize: 12 }}>The other Studio regions remain available. Try reloading this region.</p>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => this.setState({ hasError: false, message: "" })}>Try again</button>
        </div>
      );
    }
    return this.props.children;
  }
}
