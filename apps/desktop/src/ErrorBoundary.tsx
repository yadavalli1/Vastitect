import { Component, type ErrorInfo, type ReactNode } from "react";
import { TriangleAlert } from "lucide-react";
import { collectDiagnostics, recordDiagnostic } from "./diagnostics";
import { t } from "./i18n";

interface Props {
  scope: string;
  resetKey?: string | number;
  fullScreen?: boolean;
  onSave?: () => Promise<boolean>;
  children: ReactNode;
}

interface State {
  error?: Error;
  status?: string;
}

/** Catch rendering errors inside the app or individual panels so one failure never blanks the window. */
export class ErrorBoundary extends Component<Props, State> {
  state: State = {};

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    recordDiagnostic("error", `[${this.props.scope}] ${error.message} ${info.componentStack?.slice(0, 400) ?? ""}`);
  }

  componentDidUpdate(prevProps: Props) {
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: undefined, status: undefined });
    }
  }

  render() {
    if (!this.state.error) return this.props.children;
    const { scope, fullScreen, onSave } = this.props;
    const details = `${this.state.error.message}\n${this.state.error.stack ?? ""}`;
    return (
      <div className={fullScreen ? "page" : "panel card-pad"} role="alert" style={fullScreen ? { maxWidth: 760 } : { margin: 8 }}>
        <div className="flex items-center gap-2" style={{ marginBottom: 8 }}>
          <TriangleAlert size={18} className="sev-error" aria-hidden />
          <strong>{t("Something went wrong in {scope}", { scope })}</strong>
        </div>
        <pre className="code-block" style={{ whiteSpace: "pre-wrap", maxHeight: 220 }}>{details}</pre>
        <div className="flex gap-2 items-center" style={{ flexWrap: "wrap" }}>
          <button type="button" className="btn primary" onClick={() => this.setState({ error: undefined, status: undefined })}>{t("Retry")}</button>
          {onSave && (
            <button
              type="button"
              className="btn"
              onClick={async () => {
                try {
                  const ok = await onSave();
                  this.setState({ status: ok ? t("Saved") : t("Save failed") });
                } catch {
                  this.setState({ status: t("Save failed") });
                }
              }}
            >
              {t("Save now")}
            </button>
          )}
          <button
            type="button"
            className="btn"
            onClick={async () => {
              try {
                const text = await collectDiagnostics({ scope, error: this.state.error?.message });
                await navigator.clipboard.writeText(`${text}\n\n--- Error ---\n${details}`);
                this.setState({ status: t("Copied") });
              } catch {
                this.setState({ status: t("Could not copy") });
              }
            }}
          >
            {t("Copy error details")}
          </button>
          {this.state.status && <span className="muted">{this.state.status}</span>}
        </div>
      </div>
    );
  }
}
