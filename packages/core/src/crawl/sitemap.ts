const XML_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const decodeXml = (s: string) => s.replace(/&(?:#(x[0-9a-f]{1,6}|\d{1,7})|(amp|lt|gt|quot|apos));/gi, (all, num: string | undefined, name: string | undefined) => {
  if (name) return XML_ENTITIES[name.toLowerCase()]!;
  const code = Number(/^x/i.test(num!) ? `0${num}` : num);
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
});

/** Minimal, dependency-free sitemap / sitemap-index parser (plain or CDATA-wrapped locations). */
export function parseSitemap(xml: string): { urls: string[]; sitemaps: string[] } {
  const urls: string[] = [];
  const sitemaps: string[] = [];
  const isIndex = /<sitemapindex[\s>]/i.test(xml);
  for (const m of xml.matchAll(/<loc>\s*(?:<!\[CDATA\[\s*([^\]\s]+)\s*\]\]>|([^<\s]+))\s*<\/loc>/gi)) {
    const loc = m[1] ?? decodeXml(m[2]!); // CDATA is literal text: entities inside it are not decoded
    (isIndex ? sitemaps : urls).push(loc);
  }
  return { urls, sitemaps };
}

const TRACKING_PARAM = /^(?:utm_\w+|gclid|gbraid|wbraid|dclid|fbclid|msclkid|yclid|twclid|ttclid|igshid|mc_cid|mc_eid|_hsenc|_hsmi)$/i;

/** What makes two links "the same page" for the crawler: fragment, ad/analytics parameters and a trailing slash are ignored. The URL that is fetched stays as the site wrote it. */
export function pageKey(url: string): string {
  let u: URL;
  try { u = new URL(url); } catch { return url; }
  u.hash = "";
  for (const k of [...u.searchParams.keys()]) if (TRACKING_PARAM.test(k)) u.searchParams.delete(k);
  if (u.pathname.length > 1 && u.pathname.endsWith("/")) u.pathname = u.pathname.slice(0, -1);
  return u.toString();
}
