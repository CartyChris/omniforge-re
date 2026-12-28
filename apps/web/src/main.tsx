import { installGlobalLogging } from "./lib/log";
import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import "./styles/index.css";
import App from "./App";

// a launched program in a tab of its own is not a second copy of the app: starting one would run its recovery on work the first is still doing
const PlayWindow = lazy(() => import("./pages/PlayWindow")); const alone = () => location.hash.startsWith("#/play/"); const was = alone();
window.addEventListener("hashchange", () => { if (alone() !== was) location.reload(); });
createRoot(document.getElementById("root")!).render(<StrictMode>{was ? <Suspense fallback={null}><PlayWindow /></Suspense> : <App />}</StrictMode>);
installGlobalLogging();
