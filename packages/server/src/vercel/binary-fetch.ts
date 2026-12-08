import { binaryFetchHandler } from "../handlers.js";
import { nodeAdapter } from "./adapter.js";
export default nodeAdapter((req) => binaryFetchHandler(req, { mode: "hosted" }));
