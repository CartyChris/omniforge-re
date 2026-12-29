import { binaryFetchHandler } from "../handlers.js";
import { nodeAdapter } from "./adapter.js";
import { hosted } from "./hosted.js";
export default nodeAdapter(hosted("binary", (req) => binaryFetchHandler(req, { mode: "hosted" })));
