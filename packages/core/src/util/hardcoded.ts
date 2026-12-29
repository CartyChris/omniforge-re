/**
 * Hard-coded credentials in program code: a quoted literal given to a name such as dbPassword, API_KEY or client_secret.
 * Only literals count, so `token = next()` is never a finding, and a literal is let through only when it plainly is something
 * else (a placeholder, a label, a CSS class, an i18n key, another name). When in doubt it is reported.
 */
const CODE_FILE = /\.(?:[cm]?[jt]sx?|vue|svelte|astro|html?|pyi?|rb|php|java|kts?|scala|groovy|gradle|go|rs|c|h|cc|cpp|cxx|hpp|cs|swift|mm?|dart|lua|sh|bash|zsh|ps1|psm1|pl|pm|exs?|sql|r|jl|tf|hcl|coffee)$/i;

const KEYWORD = "password|passwd|pwd|secret|api[_-]?key|access[_-]?key|auth[_-]?token|private[_-]?key|client[_-]?secret";
/**
 * keyword + rest of the name · closing quote or bracket · type or C# accessors · operator · string prefix · literal of 8+ characters.
 * Every repeat is bounded, and a literal ends at the next quote of its kind, so the scan stays linear.
 */
const ASSIGNED = new RegExp(
  `(?:${KEYWORD})([\\w$-]{0,60})(["'\`]?)\\]?\\s{0,20}(?::\\s{0,5}[\\w.<>|\\[\\] ]{1,60}?\\s{0,5}(?==[^=>])|\\{[^{}\\n]{1,60}\\}\\s{0,5}(?==[^=>])|string\\s{1,5}(?==[^=>]))?` +
  `(=>|:=|=(?!=)|:(?!:)|\\|\\||\\?\\?|,)\\s{0,40}(?:[@$]{1,2}|[bBrRfFuU]{1,2}|new\\s{1,5}String\\(\\s{0,5})?` +
  `(?:"((?:\\\\.|[^"\\\\\\n]){8,10000})"|'((?:\\\\.|[^'\\\\\\n]){8,10000})'|\`((?:\\\\.|[^\`\\\\\\n]){8,10000})\`)`, "gi");
const HAS_KEYWORD = new RegExp(KEYWORD, "i");

const flat = (s: string) => s.replace(/[^a-z0-9]/gi, "").toLowerCase();

const NOT_A_CREDENTIAL: RegExp[] = [
  /\[REDACTED/, // already replaced by a more exact rule
  /^(.)\1+$|^[x*.•-]+$|x{5,}/i, // ********, xxxx-xxxx
  /^<.*>$|\$\{.*\}|\$\(.*\)|\{\{.*\}\}|#\{.*\}|%\(\w+\)s|%[sdv]|^%\w+%$|\{[a-z_][\w.]*\}|^\$[a-z_]\w*$/i, // filled in elsewhere
  /^(?:process\.env|import\.meta\.env|os\.environ|env[.:(]|secrets\.|vault:|op:\/\/)/i,
  /^(?:change|replace|insert|enter|fill|put|set|add|use)[-_. ]?(?:me|this|it|in|here|your|with|a|the)(?![a-z])|^changeit$|^your(?![a-z])|^your[A-Z]|place-?holder|example|^todo\b|^redacted$|^not[-_ ]?(?:set|used)$/i,
  /(?:^|[^a-z])(?:test|testing|dummy|fake|mock|sample|foo|foobar)(?![a-z])|^(?:test|dummy|fake|mock|sample)(?:pass|pwd|secret|key|token|api|user)/i,
  /^[a-z][a-z0-9+.-]{0,20}:\/\/(?![^/]*:[^/]*@)/i, // an address; one with a password in it is another rule's
  /^\.{0,2}\/[a-z:{][\w.:{}-]*(?:\/[a-z:{][\w.:{}-]*)*\/?$/, // a path
  /^[#.][a-z]+(?:[-_][a-z]+)*$|^[#.][a-z]+(?:[A-Z][a-z]+)+$|^[\w.#-]*\[[\w-]+[~^$*|]?=.*\]/, // a selector
  /^\^.*\$$|\(\?[=!:]/, // a pattern
  /^[+,;)\]}.?&|].*[-+(,[{=:?&|]$/, // the code between two strings: "password:"+f(x)+"…"
];

/** Words the way a person writes them: they alternate vowels and consonants, which random letters do not for long. */
const wordLike = (s: string) => s.length <= 3 || s.length <= 14 && /[aeiouy]/i.test(s) && !/[^aeiouy]{5}/i.test(s) && !/[aeiou]{4}/i.test(s);

function isCredential(name: string, value: string): boolean {
  if (NOT_A_CREDENTIAL.some((re) => re.test(value))) return false;
  if (/^[\w.-]+$/.test(value) && flat(name).includes(flat(value))) return false; // S3_SECRET: "s3-secret"
  // a sentence or a label; a word that mixes letters with digits inside it is still taken for a password
  if (/\s/.test(value)) return value.length < 60 && value.split(/\s+/).some((w) => /[a-z]\d+[a-z]/i.test(w)) && !/[<>;{}]/.test(value);
  if (/[^A-Za-z_.:/-]/.test(value)) return !/^[A-Z][A-Z0-9]*(?:_[A-Z][A-Z0-9]*)+$/.test(value) || !HAS_KEYWORD.test(value); // digits and symbols, unless it is a constant's name (S3_SECRET_KEY)
  if (/(?:^|[^a-z])(?:my|super|top|very)[-_]?(?:super|top|very)?[-_]?(?:secret|pass|pwd|key)/i.test(value)) return true;
  const words = value.split(/[-_.:/]|(?<=[a-z])(?=[A-Z])/).filter(Boolean);
  if (!words.every(wordLike)) return true;
  // names of things: one word, UPPER_CASE, login.password.label, btn-primary, X-Api-Key, SecretString. Four words and more that say nothing about a key are a passphrase.
  return words.length > 3 && !HAS_KEYWORD.test(value) && !/[.:/]/.test(value);
}

/** Replaces hard-coded credentials in a code file with `[REDACTED:hard-coded-secret]`, keeping the quotes; other files are returned as they are. */
export function redactHardcoded(path: string, text: string): { text: string; found: boolean } {
  if (!CODE_FILE.test(path)) return { text, found: false };
  let out = "", at = 0; ASSIGNED.lastIndex = 0;
  for (let m = ASSIGNED.exec(text); m; m = ASSIGNED.exec(text)) {
    const value = m[4] ?? m[5] ?? m[6]!, end = ASSIGNED.lastIndex;
    ASSIGNED.lastIndex = m.index + 3; // a match that is dropped may have begun at a closing quote: look again right behind the keyword's start
    // the name's start: at most 60 characters back
    const before = text.slice(Math.max(0, m.index - 60), m.index), head = /[\w$-]*$/.exec(before)![0], ahead = before.slice(0, before.length - head.length);
    if (ahead.endsWith("/")) continue; // a path: "/etc/passwd": "…"
    if (m[3] === "," && !(m[2] && /\(\s*["'`]$/.test(ahead))) continue; // only f("password", "value")
    if (!isCredential(head + m[0].slice(0, m[0].search(/["'`\]\s:=,|?{]/)), value)) continue;
    ASSIGNED.lastIndex = end;
    const start = m.index + m[0].length - 1 - value.length;
    out += text.slice(at, start) + "[REDACTED:hard-coded-secret]"; at = start + value.length;
  }
  return { text: out + text.slice(at), found: at > 0 };
}
