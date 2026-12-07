import React from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import { App } from "./App";
import { ErrorBoundary } from "./ErrorBoundary";
import { recordDiagnostic } from "./diagnostics";
import { app, boot, saveNow, set, toast } from "./state";
import { t } from "./i18n";

// Startup must never hang silently: show what went wrong instead of "Loading…".
const showBootError = (e: unknown) => {
  const msg = e instanceof Error ? `${e.message}\n${e.stack ?? ""}` : String(e);
  set({ phase: "error" as never, bootError: msg });
};
let lastErrorToast = 0;
const reportRuntimeError = (e: unknown) => {
  if (app.getState().phase === "loading") {
    showBootError(e);
    return;
  }
  const msg = e instanceof Error ? `${e.message}\n${e.stack ?? ""}` : String(e);
  if (msg.includes("ResizeObserver loop")) return;
  recordDiagnostic("error", msg);
  const now = Date.now();
  if (now - lastErrorToast > 5000) {
    lastErrorToast = now;
    toast(t("An unexpected error occurred. Details were logged to diagnostics."));
  }
};
window.addEventListener("error", (e) => reportRuntimeError(e.error ?? e.message));
window.addEventListener("unhandledrejection", (e) => reportRuntimeError(e.reason));
boot().catch(showBootError);
createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <ErrorBoundary scope={t("application")} fullScreen onSave={saveNow}>
      <App />
    </ErrorBoundary>
  </React.StrictMode>,
);
