import { forwardHandler } from "../handlers.js";
import { nodeAdapter } from "./adapter.js";
import { hosted } from "./hosted.js";
export default nodeAdapter(hosted("forward", (req) => forwardHandler(req, { mode: "hosted" })));
