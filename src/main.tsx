import "@fontsource-variable/instrument-sans";
import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { applyTheme, cachedTheme } from "./lib/theme";
import { startZoom } from "./lib/zoom";
import { startStyles } from "./styles/runtime";
import "./styles.css";
import "./styles/fonts.css";
import "./styles/layout.css";

applyTheme(cachedTheme());
startStyles();
startZoom();

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
