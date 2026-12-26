import "@blocknote/core/fonts/inter.css";
import "@blocknote/mantine/style.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import { loadAccount } from "./identity.js";
import { LANG } from "./lang.js";
import "./styles.css";

document.documentElement.lang = LANG;

await loadAccount();
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
