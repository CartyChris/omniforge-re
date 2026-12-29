import { boxedwineHandler } from "../unkernel-distro.js";
import { nodeAdapter } from "./adapter.js";
import { hosted } from "./hosted.js";
export default nodeAdapter(hosted("image", (req) => boxedwineHandler(req, { sameOrigin: true })));
