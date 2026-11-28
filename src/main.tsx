import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import { App } from "./App";
import { inTauri } from "./lib/api";
import { Widget } from "./components/Widget";
import { getCurrentWindow } from "@tauri-apps/api/window";

if (inTauri) document.documentElement.classList.add("tauri");
// One bundle for both windows: the widget window loads the same page.
const isWidget = inTauri ? getCurrentWindow().label === "widget" : location.hash === "#widget";
if (isWidget) document.documentElement.classList.add("widget");

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {isWidget ? <Widget /> : <App />}
  </StrictMode>,
);
