import { createRoot } from "react-dom/client";
import { Provider } from "jotai";
import { App } from "./App.tsx";
import { reportClientError, reportRenderError, store } from "./atoms/client.ts";
import "@ui-sdk/core/web.css";
import "./styles.css";
import "./palette.css";

addEventListener("error", (e) => reportClientError(e.error ?? e.message, "error"));
addEventListener("unhandledrejection", (e) => reportClientError(e.reason, "rejection"));
createRoot(document.getElementById("root")!, { onUncaughtError: reportRenderError }).render(
  <Provider store={store}>
    <App />
  </Provider>,
);
