/**
 * robots.txt parser implementing RFC 9309 group matching with longest-match
 * precedence (Allow wins ties), `*` wildcards and `$` anchors.
 */
export interface RobotsRules {
  allow(path: string): boolean;
  crawlDelay?: number;
  sitemaps: string[];
}

interface Rule {
  allow: boolean;
  pattern: string;
  matches: (path: string) => boolean;
}

/**
 * robots.txt is written by the site, so a rule such as `/*a*a*a*…b` must not be able to stall the crawler: each literal
 * between wildcards is searched once, left to right, instead of compiling the rule to a backtracking regular expression.
 */
function matcher(pattern: string): (path: string) => boolean {
  const anchored = pattern.endsWith("$");
  const parts = (anchored ? pattern.slice(0, -1) : pattern).split("*");
  const first = parts[0]!, last = parts[parts.length - 1]!;
  return (path) => {
    if (!path.startsWith(first)) return false;
    if (parts.length === 1) return !anchored || path.length === first.length;
    let at = first.length;
    for (const part of parts.slice(1, anchored ? -1 : undefined)) {
      const hit = path.indexOf(part, at);
      if (hit < 0) return false;
      at = hit + part.length;
    }
    return !anchored || (path.length - last.length >= at && path.endsWith(last));
  };
}

export function parseRobots(txt: string, userAgent: string): RobotsRules {
  const ua = userAgent.toLowerCase();
  const groups: { agents: string[]; rules: Rule[]; delay?: number }[] = [];
  const sitemaps: string[] = [];
  let current: { agents: string[]; rules: Rule[]; delay?: number } | null = null;
  let lastWasAgent = false;
  for (const raw of txt.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    if (!line) continue;
    const idx = line.indexOf(":");
    if (idx < 0) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();
    if (key === "user-agent") {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (key === "sitemap") {
      sitemaps.push(value);
      continue;
    }
    if (!current) continue;
    if (key === "allow" || key === "disallow") {
      if (key === "disallow" && value === "") continue; // empty disallow = allow all
      current.rules.push({ allow: key === "allow", pattern: value, matches: matcher(value) });
    } else if (key === "crawl-delay") {
      const n = Number(value);
      if (!Number.isNaN(n)) current.delay = n;
    }
  }
  // Pick the most specific group: exact product token match, else "*".
  const token = ua.split(/[\/\s]/)[0] ?? ua;
  const specific = groups.filter((g) => g.agents.some((a) => a !== "*" && token.includes(a)));
  const chosen = specific.length ? specific : groups.filter((g) => g.agents.includes("*"));
  const rules = chosen.flatMap((g) => g.rules);
  const delay = chosen.find((g) => g.delay !== undefined)?.delay;
  return {
    sitemaps,
    crawlDelay: delay,
    allow(path: string) {
      if (path === "/robots.txt") return true;
      let best: Rule | null = null;
      for (const r of rules) {
        if (!r.matches(path)) continue;
        if (!best || r.pattern.length > best.pattern.length || (r.pattern.length === best.pattern.length && r.allow)) best = r;
      }
      return best ? best.allow : true;
    },
  };
}
