import { unkernelDebianHandler } from "../unkernel-distro.js";
import { nodeAdapter } from "./adapter.js";
export default nodeAdapter((req) => unkernelDebianHandler(req, { sameOrigin: true }));
