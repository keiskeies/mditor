/**
 * Error boundaries (§10 risk: a failure must never blank the window).
 *
 * Two levels, because they protect different things:
 *
 * - `PaneErrorBoundary` wraps a derived view (the preview pane). If it throws
 *   during render *or in one of its effects*, React would otherwise unmount the
 *   whole tree — which is exactly how the M4 release build ended up showing an
 *   empty window. Instead we swap the pane for a short notice and keep the
 *   editor (the source of truth) usable. `resetKey` is the automatic recovery
 *   handle: change it (doc / mode / options) and the boundary retries.
 *
 * - `RootErrorBoundary` is the last line around `<App/>`: any unhandled render
 *   failure becomes a readable message with *inline* styles, never a blank
 *   client area. A packaged app has no devtools, so anything the user can see
 *   is also what the accessibility tree exposes to the exe smoke.
 */
import { Component, type CSSProperties, type ErrorInfo, type ReactNode } from "react";

interface BaseProps {
  /** short name used in the console line, e.g. "Preview" */
  label?: string;
  /** user-visible strings, localised by the caller (this class has no store access) */
  title?: string;
  retryLabel?: string;
  children: ReactNode;
}

interface State {
  error: Error | null;
}

/** the notice markup; `inline` keeps it usable when our stylesheet failed too */
function notice(error: Error, props: BaseProps, retry: () => void, inline: boolean): ReactNode {
  const title = props.title ?? `${props.label ?? "Pane"} unavailable`;
  const retryText = props.retryLabel ?? "Retry";
  if (!inline) {
    return (
      <div className="pane-error" data-testid="pane-error" role="alert">
        <div className="pane-error__title">{title}</div>
        <pre className="pane-error__detail">{error.message}</pre>
        <button className="pane-error__retry" onClick={retry} data-testid="pane-error-retry">
          {retryText}
        </button>
      </div>
    );
  }
  const box: CSSProperties = {
    padding: 24,
    height: "100%",
    boxSizing: "border-box",
    overflow: "auto",
    color: "var(--fg-dim,#bbb)",
  };
  const pre: CSSProperties = {
    whiteSpace: "pre-wrap",
    wordBreak: "break-word",
    color: "#e06c75",
    fontFamily: "var(--font-mono,monospace)",
    margin: "0 0 12px",
  };
  return (
    <div className="pane-error" data-testid="pane-error" role="alert" style={box}>
      <div className="pane-error__title" style={{ fontSize: 16, marginBottom: 10, color: "#eee" }}>
        {title}
      </div>
      <pre style={pre}>{error.message}</pre>
      <button onClick={retry} data-testid="pane-error-retry">
        {retryText}
      </button>
    </div>
  );
}

export class PaneErrorBoundary extends Component<BaseProps & { resetKey?: string }, State> {
  override state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    // logged (console, and therefore the webview log), never rethrown
    console.error(`[mditor] ${this.props.label ?? "pane"} failed to render:`, error, info.componentStack);
  }

  override componentDidUpdate(prev: BaseProps & { resetKey?: string }): void {
    if (prev.resetKey !== this.props.resetKey && this.state.error) this.setState({ error: null });
  }

  override render(): ReactNode {
    if (!this.state.error) return this.props.children;
    return notice(this.state.error, this.props, () => this.setState({ error: null }), false);
  }
}

export class RootErrorBoundary extends Component<BaseProps, State> {
  override state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("[mditor] unhandled render failure:", error, info.componentStack);
  }

  override render(): ReactNode {
    if (!this.state.error) return this.props.children;
    return notice(this.state.error, this.props, () => this.setState({ error: null }), true);
  }
}
