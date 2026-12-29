import { analyzeHandler } from "../handlers.js";
import { nodeAdapter } from "./adapter.js";
import { hosted } from "./hosted.js";
export default nodeAdapter(hosted("analyze", (req) => analyzeHandler(req, { mode: "hosted" })));
