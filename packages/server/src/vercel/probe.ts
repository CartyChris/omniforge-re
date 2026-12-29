import { probeHandler } from "../handlers.js";
import { nodeAdapter } from "./adapter.js";
import { hosted } from "./hosted.js";
export default nodeAdapter(hosted("probe", (req) => probeHandler(req, { mode: "hosted" })));
