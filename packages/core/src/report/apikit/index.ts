/**
 * API kit: the endpoints of an investigation written down as an OpenAPI document, a Postman collection, a TypeScript client and a mock server.
 * All of it is pure and deterministic, holds no recorded value beyond the words of status-like fields (see analyze/apishape.ts), and states in the file itself how much of it was seen.
 */
import type { Investigation } from "../../schema.js";
import { toTsClient } from "./client.js";
import { toMockServer } from "./mock.js";
import { toOpenApi, toOpenApiYaml } from "./openapi.js";
import { toPostman } from "./postman.js";

export { toMockServer, toOpenApi, toOpenApiYaml, toPostman, toTsClient };

/** Every file of the kit by name, as the export bundle stores them; none when the analysis has no HTTP endpoint. */
export function apiKitFiles(inv: Investigation): Record<string, string> {
  const doc = toOpenApi(inv); if (!Object.keys(doc.paths).length) return {};
  return { "openapi.json": JSON.stringify(doc, null, 2), "openapi.yaml": toOpenApiYaml(inv), "postman_collection.json": JSON.stringify(toPostman(inv), null, 2), "client.ts": toTsClient(inv), "mock-server.mjs": toMockServer(inv) };
}
