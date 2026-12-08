import { createRoot } from "react-dom/client";
import { Provider } from "jotai";
import { App } from "./App.tsx";
import { reportClientError, reportRenderError, store } from "./atoms/client.ts";
import "@fontsource/ibm-plex-sans/400.css";
import "@fontsource/ibm-plex-sans/500.css";
import "@fontsource/ibm-plex-sans/600.css";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "@ui-sdk/core/web.css";
import "./styles.css";
import "./palette.css";
import "./theme.css";

addEventListener("error", (e) => reportClientError(e.error ?? e.message, "error"));
addEventListener("unhandledrejection", (e) => reportClientError(e.reason, "rejection"));
createRoot(document.getElementById("root")!, { onUncaughtError: reportRenderError }).render(
  <Provider store={store}>
    <App />
  </Provider>,
);
