/** Postman collection (v2.1): a folder per host, with the host and the credentials as variables to fill in. */
import type { Investigation, JsonShape } from "../../schema.js";
import { buildModel, type ApiOp } from "./model.js";

/** An empty body to type into: every field, no invented value. */
function blank(s: JsonShape): unknown {
  const t = [s.type ?? "null"].flat()[0];
  return t === "object" ? Object.fromEntries(Object.entries(s.properties ?? {}).map(([k, v]) => [k, blank(v)])) : t === "array" ? (s.items ? [blank(s.items)] : []) : t === "string" ? s.enum?.[0] ?? "" : t === "boolean" ? false : t === "null" ? null : 0;
}
/** `{{name}}` in a collection reads a variable, so a captured name must never contain it. */
const plain = (s: string) => s.replace(/\{\{/g, "{ {");

export function toPostman(inv: Investigation): Record<string, unknown> {
  const m = buildModel(inv); const variable: { key: string; value: string }[] = [];
  const item = m.origins.map((origin, i) => {
    const n = i ? String(i + 1) : ""; const ops = m.ops.filter((o) => o.origins.includes(origin)); const needs = new Set<string>(); const v = (name: string) => { needs.add(name); return `{{${name}${n}}}`; };
    const pairs = (o: Record<string, string>) => Object.entries(o).map(([key, value]) => ({ key, value, type: "string" }));
    const auth = (o: ApiOp) => (o.auth === "bearer" || o.auth === "oauth2" ? { type: "bearer", bearer: pairs({ token: v("token") }) } : o.auth === "basic" || o.auth === "digest" ? { type: o.auth, [o.auth]: pairs({ username: v("username"), password: v("password") }) }
      : o.authParam ? { type: "apikey", apikey: pairs({ key: plain(o.authParam.name), value: v("apiKey"), in: o.authParam.in }) } : { type: "noauth" });
    const requests = ops.map((o) => {
      const whole = (seg: string) => seg.match(/^\{([^{}]+)\}$/)?.[1]; const path = o.path.split("/").slice(1).map((seg) => (whole(seg) ? `:${whole(seg)}` : seg.replace(/\{([^{}]+)\}/g, ":$1")));
      const query = o.params.filter((p) => p.in === "query" && p !== o.authParam).map((p) => ({ key: plain(p.name), value: "", ...(p.required ? {} : { disabled: true }) })); const variables = o.params.filter((p) => p.in === "path").map((p) => ({ key: p.name, value: "" }));
      const on = query.filter((q) => !("disabled" in q)); const form = o.request && /urlencoded|form-data/.test(o.request.contentType) ? Object.keys(o.request.schema.properties ?? {}).map((k) => ({ key: plain(k), value: "", type: "text" })) : undefined;
      const body = !o.request ? undefined : form ? (/urlencoded/.test(o.request.contentType) ? { mode: "urlencoded", urlencoded: form } : { mode: "formdata", formdata: form }) : /json/.test(o.request.contentType) ? { mode: "raw", raw: plain(JSON.stringify(blank(o.request.schema), null, 2)), options: { raw: { language: "json" } } } : { mode: "raw", raw: "" };
      return { name: `${o.method} ${o.path}`, request: {
        method: o.method, auth: auth(o), header: [...(o.request && !form ? [{ key: "Content-Type", value: o.request.contentType }] : []), ...o.params.filter((p) => p.in === "header" && p !== o.authParam).map((p) => ({ key: plain(p.name), value: "", ...(p.required ? {} : { disabled: true }) }))],
        ...(body ? { body } : {}), url: { raw: `{{baseUrl${n}}}/${path.join("/")}${on.length ? `?${on.map((q) => `${encodeURIComponent(q.key)}=`).join("&")}` : ""}`, host: [`{{baseUrl${n}}}`], path, ...(query.length ? { query } : {}), ...(variables.length ? { variable: variables } : {}) },
        description: o.schema === "unknown" ? "Only the address is known." : o.observed ? `Seen ${o.observed} time${o.observed === 1 ? "" : "s"} in the recorded traffic.` : "From the supplied document.",
      }, response: [] };
    });
    variable.push({ key: `baseUrl${n}`, value: origin }, ...[...needs].sort().map((k) => ({ key: k + n, value: "" })));
    return { name: origin || "Host not known", item: requests };
  });
  return { info: { name: plain(`${m.name} API`), description: m.summary, schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json" }, item, variable };
}
