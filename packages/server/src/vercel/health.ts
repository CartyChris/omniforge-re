import { nodeAdapter } from "./adapter.js";
import { healthHandler } from "../handlers.js";
export default nodeAdapter((r) => healthHandler(r, { mode: "hosted" }));
