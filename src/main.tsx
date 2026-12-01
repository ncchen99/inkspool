import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles/fonts.css";
import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/app.css";
import "./styles/pages.css";
import "./styles/spatial.css";
import { App } from "./App";
import { detectLocale, loadLocale } from "./lib/i18n";

// Only the active locale's dictionary is downloaded, before the first render (no flash of keys).
void loadLocale(detectLocale())
  .catch(() => loadLocale("zh-TW"))
  .finally(() =>
    createRoot(document.getElementById("root")!).render(
      <StrictMode>
        <App />
      </StrictMode>,
    ),
  );

// CJK web fonts are large (unicode-range sliced); load their CSS off the critical path.
void import("./styles/fonts-cjk.css");
