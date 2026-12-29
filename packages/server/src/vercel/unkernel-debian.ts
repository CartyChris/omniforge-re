import { unkernelDebianHandler } from "../unkernel-distro.js";
import { nodeAdapter } from "./adapter.js";
import { hosted } from "./hosted.js";
export default nodeAdapter(hosted("image", (req) => unkernelDebianHandler(req, { sameOrigin: true })));
