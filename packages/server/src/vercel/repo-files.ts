import { repoFilesHandler } from "../handlers.js";
import { nodeAdapter } from "./adapter.js";
import { hosted } from "./hosted.js";
export default nodeAdapter(hosted("repo", (req) => repoFilesHandler(req, { mode: "hosted" })));
