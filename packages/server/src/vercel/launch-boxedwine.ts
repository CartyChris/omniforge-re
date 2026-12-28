import { boxedwineHandler } from "../unkernel-distro.js";
import { nodeAdapter } from "./adapter.js";
export default nodeAdapter((req) => boxedwineHandler(req, { sameOrigin: true }));
