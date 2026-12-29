/** Character codes and glyph names → Unicode for fonts that carry no character map of their own (ISO 32000-1, annex D; Adobe Glyph List names). */

const WIN_80 = "€•‚ƒ„…†‡ˆ‰Š‹Œ•Ž••‘’“”•–—˜™š›œ•žŸ";
const MAC_80 = "ÄÅÇÉÑÖÜáàâäãåçéèêëíìîïñóòôöõúùûü†°¢£§•¶ß®©™´¨≠ÆØ∞±≤≥¥µ∂∑∏π∫ªºΩæø¿¡¬√ƒ≈∆«»…\u00a0ÀÃÕŒœ–—“”‘’÷◊ÿŸ⁄¤‹›ﬁﬂ‡·‚„‰ÂÊÁËÈÍÎÏÌÓÔ\uf8ffÒÚÛÙıˆ˜¯˘˙˚¸˝˛ˇ";
const DOC_18 = "˘ˇˆ˙˝˛˚˜", DOC_80 = "•†‡…—–ƒ⁄‹›−‰„“”‘’‚™ﬁﬂŁŒŠŸŽıłœšž\u0000€";
// StandardEncoding from 0xA1; a space marks a code without a character
const STD_A1 = "¡¢£⁄¥ƒ§¤'“«‹›ﬁﬂ –†‡· ¶•‚„”»…‰ ¿ `´ˆ˜¯˘˙¨ ˚¸ ˝˛ˇ—                Æ ª    ŁØŒº     æ   ı  łøœß    ";
// The Symbol font from 0x21 and from 0xA0
const SYM_21 = "!∀#∃%&∋()∗+,−./0123456789:;<=>?≅ΑΒΧΔΕΦΓΗΙϑΚΛΜΝΟΠΘΡΣΤΥςΩΞΨΖ[∴]⊥_‾αβχδεφγηιϕκλμνοπθρστυϖωξψζ{|}∼";
const SYM_A0 = "€ϒ′≤⁄∞ƒ♣♦♥♠↔←↑→↓°±″≥×∝∂•÷≠≡≈…│─↵ℵℑℜ℘⊗⊕∅∩∪⊃⊇⊄⊂⊆∈∉∠∇®©™∏√⋅¬∧∨⇔⇐⇑⇒⇓◊〈®©™∑";
// The marks of ZapfDingbats that documents use as bullets
const DINGBATS: Record<number, string> = { 0x33: "✓", 0x34: "✔", 0x35: "✕", 0x36: "✖", 0x37: "✗", 0x38: "✘", 0x6c: "●", 0x6d: "❍", 0x6e: "■", 0x6f: "❏", 0x70: "❐", 0x71: "❑", 0x72: "❒", 0x73: "▲", 0x74: "▼", 0x75: "◆", 0x76: "❖", 0xa8: "♣", 0xa9: "♦", 0xaa: "♥", 0xab: "♠", 0xd5: "→", 0xe0: "➠" };

export type BaseEncoding = "standard" | "win" | "mac" | "doc" | "symbol" | "dingbats";
const pick = (s: string, i: number) => { const c = [...s][i]; return c && c !== " " && c !== "\0" ? c : ""; };

export function decodeCode(enc: BaseEncoding, c: number): string {
  if (enc === "dingbats") return DINGBATS[c] ?? (c === 32 ? " " : "");
  if (enc === "symbol") return c === 32 ? " " : c >= 0xa0 ? pick(SYM_A0, c - 0xa0) : c > 32 ? pick(SYM_21, c - 0x21) : "";
  if (c >= 32 && c < 127) return enc === "standard" && c === 39 ? "’" : enc === "standard" && c === 96 ? "‘" : String.fromCharCode(c);
  if (enc === "win") return c >= 0xa0 ? String.fromCharCode(c) : c >= 0x80 ? pick(WIN_80, c - 0x80) : c === 127 ? "•" : "";
  if (enc === "mac") return c >= 0x80 ? pick(MAC_80, c - 0x80) : "";
  if (enc === "doc") return c === 0xa0 ? "€" : c > 0xa0 ? String.fromCharCode(c) : c >= 0x80 ? pick(DOC_80, c - 0x80) : c >= 0x18 && c < 0x20 ? pick(DOC_18, c - 0x18) : c === 9 || c === 10 || c === 13 ? String.fromCharCode(c) : "";
  return c >= 0xa1 ? pick(STD_A1, c - 0xa1) : "";
}

const NAMES = new Map<string, string>(("space=\u0020 exclam=! quotedbl=\" numbersign=# dollar=$ percent=% ampersand=& quotesingle=' parenleft=( parenright=) asterisk=* plus=+ comma=, hyphen=- period=. slash=/ zero=0 one=1 two=2 three=3 four=4 five=5 six=6 seven=7 eight=8 nine=9 colon=: semicolon=; less=< equal== greater=> question=? at=@ bracketleft=[ backslash=\\ bracketright=] asciicircum=^ underscore=_ grave=` braceleft={ bar=| braceright=} asciitilde=~ " +
  "quoteleft=‘ quoteright=’ quotedblleft=“ quotedblright=” quotesinglbase=‚ quotedblbase=„ guilsinglleft=‹ guilsinglright=› guillemotleft=« guillemotright=» endash=– emdash=— bullet=• ellipsis=… dagger=† daggerdbl=‡ perthousand=‰ fraction=⁄ " +
  "exclamdown=¡ questiondown=¿ cent=¢ sterling=£ currency=¤ yen=¥ florin=ƒ Euro=€ section=§ paragraph=¶ copyright=© registered=® trademark=™ degree=° periodcentered=· middot=· brokenbar=¦ logicalnot=¬ plusminus=± multiply=× divide=÷ minus=− mu=µ ordfeminine=ª ordmasculine=º onesuperior=¹ twosuperior=² threesuperior=³ onequarter=¼ onehalf=½ threequarters=¾ " +
  "nbspace=\u00a0 nonbreakingspace=\u00a0 softhyphen=\u00ad sfthyphen=\u00ad acute=´ dieresis=¨ macron=¯ cedilla=¸ circumflex=ˆ tilde=˜ breve=˘ dotaccent=˙ ring=˚ hungarumlaut=˝ ogonek=˛ caron=ˇ " +
  "AE=Æ ae=æ OE=Œ oe=œ Oslash=Ø oslash=ø germandbls=ß Germandbls=ẞ Eth=Ð eth=ð Thorn=Þ thorn=þ Lslash=Ł lslash=ł dotlessi=ı dotlessj=ȷ Dcroat=Đ dcroat=đ Hbar=Ħ hbar=ħ Eng=Ŋ eng=ŋ " +
  "ff=ff fi=fi fl=fl ffi=ffi ffl=ffl f_f=ff f_i=fi f_l=fl f_f_i=ffi f_f_l=ffl " +
  "notequal=≠ lessequal=≤ greaterequal=≥ approxequal=≈ infinity=∞ summation=∑ product=∏ radical=√ integral=∫ partialdiff=∂ element=∈ arrowleft=← arrowup=↑ arrowright=→ arrowdown=↓ arrowboth=↔ lozenge=◊ checkmark=✓ filledbox=■ H22073=□ H18543=▪ H18533=■ circle=○ H18531=■ triagrt=► numero=№ afii61352=№ " +
  // mathematics: the names TeX's fonts use, in the Adobe Glyph List or not
  "similar=∼ similarequal=≃ equivalence=≡ congruent=≅ proportional=∝ equivasymptotic=≍ precedes=≺ follows=≻ precedesequal=⪯ followsequal=⪰ lessmuch=≪ greatermuch=≫ minusplus=∓ asteriskmath=∗ dotmath=⋅ openbullet=◦ diamondmath=⋄ star=⋆ circleplus=⊕ circleminus=⊖ circlemultiply=⊗ circledivide=⊘ circledot=⊙ circlecopyrt=◯ bardbl=∥ prime=′ minute=′ second=″ " +
  "propersubset=⊂ propersuperset=⊃ reflexsubset=⊆ reflexsuperset=⊇ subsetsqequal=⊑ supersetsqequal=⊒ notsubset=⊄ union=∪ intersection=∩ unionmulti=⊎ unionsq=⊔ intersectionsq=⊓ emptyset=∅ owner=∋ notelement=∉ logicaland=∧ logicalor=∨ universal=∀ existential=∃ turnstileleft=⊢ turnstileright=⊣ perpendicular=⊥ latticetop=⊤ therefore=∴ angle=∠ gradient=∇ nabla=∇ coproduct=∐ wreathproduct=≀ mapsto=↦ negationslash=\u0338 " +
  "arrownortheast=↗ arrowsoutheast=↘ arrownorthwest=↖ arrowsouthwest=↙ arrowbothv=↕ arrowdblleft=⇐ arrowdblright=⇒ arrowdblup=⇑ arrowdbldown=⇓ arrowdblboth=⇔ arrowdblbothv=⇕ floorleft=⌊ floorright=⌋ ceilingleft=⌈ ceilingright=⌉ angbracketleft=⟨ angbracketright=⟩ triangle=△ triangleinv=▽ triangleright=▷ triangleleft=◁ club=♣ diamond=♦ heart=♥ spade=♠ flat=♭ natural=♮ sharp=♯ aleph=ℵ Rfractur=ℜ Ifractur=ℑ lscript=ℓ weierstrass=℘ epsilon1=ϵ theta1=ϑ pi1=ϖ omega1=ϖ rho1=ϱ phi1=ϕ Upsilon1=ϒ " +
  "Alpha=Α Beta=Β Gamma=Γ Delta=Δ Epsilon=Ε Zeta=Ζ Eta=Η Theta=Θ Iota=Ι Kappa=Κ Lambda=Λ Mu=Μ Nu=Ν Xi=Ξ Omicron=Ο Pi=Π Rho=Ρ Sigma=Σ Tau=Τ Upsilon=Υ Phi=Φ Chi=Χ Psi=Ψ Omega=Ω " +
  "alpha=α beta=β gamma=γ delta=δ epsilon=ε zeta=ζ eta=η theta=θ iota=ι kappa=κ lambda=λ nu=ν xi=ξ omicron=ο pi=π rho=ρ sigma=σ sigma1=ς tau=τ upsilon=υ phi=φ chi=χ psi=ψ omega=ω").split(" ").filter(Boolean).map((p) => { const i = p.indexOf("="); return [p.slice(0, i), p.slice(i + 1) || " "] as [string, string]; }));
const MARKS: Record<string, string> = { grave: "\u0300", acute: "\u0301", circumflex: "\u0302", tilde: "\u0303", macron: "\u0304", breve: "\u0306", dotaccent: "\u0307", dieresis: "\u0308", ring: "\u030a", hungarumlaut: "\u030b", caron: "\u030c", cedilla: "\u0327", commaaccent: "\u0327", ogonek: "\u0328", tonos: "\u0301" };

/** A glyph name → its text, or "" when the name says nothing (`g123`, `a7`). */
export function glyphText(name: string): string {
  const known = NAMES.get(name); if (known) return known;
  const base = name.replace(/\..*$/, ""); // "a.sc", "one.oldstyle"
  if (base !== name && base) return glyphText(base);
  if (/^[A-Za-z]$/.test(name)) return name;
  const large = /^([a-z]{3,30}?)(?:big|Big|bigg|Bigg|display|text)$/.exec(name); if (large) return NAMES.get(large[1]!) ?? ""; // "parenleftbig", "summationdisplay"
  let m = /^uni((?:[0-9A-Fa-f]{4})+)$/.exec(name);
  if (m && m[1]!.length <= 32) return m[1]!.match(/.{4}/g)!.map((h) => String.fromCharCode(parseInt(h, 16))).join("");
  m = /^u([0-9A-Fa-f]{4,6})$/.exec(name);
  if (m) { const v = parseInt(m[1]!, 16); return v <= 0x10ffff && !(v >= 0xd800 && v < 0xe000) ? String.fromCodePoint(v) : ""; }
  m = /^([A-Za-z]|[A-Z]?[a-z]{2,7})(grave|acute|circumflex|tilde|macron|breve|dotaccent|dieresis|ring|hungarumlaut|caron|cedilla|commaaccent|ogonek|tonos)$/.exec(name);
  if (m) { const b = m[1]!.length === 1 ? m[1]! : NAMES.get(m[1]!); if (b && b.length === 1) { const s = (b + MARKS[m[2]!]!).normalize("NFC"); if (s.length === 1) return s; } }
  m = /^afii100(\d\d)$/.exec(name); // Cyrillic
  if (m) { const n = Number(m[1]); const at = n >= 17 && n <= 49 ? [0x410, 17, 0x401] : n >= 65 && n <= 97 ? [0x430, 65, 0x451] : null; if (at) { const i = n - at[1]!; return String.fromCharCode(i === 6 ? at[2]! : at[0]! + i - (i > 6 ? 1 : 0)); } }
  return "";
}

/** A text string of the document structure: UTF-16, UTF-8 or PDFDocEncoding. */
export function textString(b: Uint8Array): string {
  if (b[0] === 0xfe && b[1] === 0xff) return utf16(b.subarray(2));
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder("utf-16le").decode(b.subarray(2));
  if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return new TextDecoder("utf-8").decode(b.subarray(3));
  let s = ""; for (const c of b.subarray(0, 100_000)) s += decodeCode("doc", c); return s;
}
export function utf16(b: Uint8Array): string { let s = ""; for (let i = 0; i + 1 < b.length; i += 2) s += String.fromCharCode((b[i]! << 8) | b[i + 1]!); return s; }

/** Advance widths of codes 32–126 for the standard fonts, which PDFs may use without stating them. */
const HELV = "278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584";
const HELV_B = "278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,333,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584";
const TIMES = "250,333,408,500,500,833,778,180,333,333,500,564,250,333,250,278,500,500,500,500,500,500,500,500,500,500,278,278,564,564,564,444,921,722,667,667,722,611,556,722,722,333,389,722,611,889,722,722,556,722,667,556,611,722,722,944,722,722,611,333,278,333,469,500,333,444,500,444,500,444,333,500,500,278,278,500,278,778,500,500,500,500,333,389,278,500,500,722,500,500,444,480,200,480,541";
const TIMES_B = "250,333,555,500,500,1000,833,278,333,333,500,570,250,333,250,278,500,500,500,500,500,500,500,500,500,500,333,333,570,570,570,500,930,722,667,722,722,667,611,778,778,389,500,778,667,944,722,778,611,778,722,556,667,722,722,1000,722,722,667,333,278,333,581,500,333,500,556,444,556,444,333,500,556,278,333,556,278,833,556,500,556,556,444,389,333,556,500,722,500,500,444,394,220,394,520";
const cache = new Map<string, number[]>();
export function standardWidth(font: string, bold: boolean, code: number): number {
  if (/courier|mono|consol/i.test(font)) return 600;
  const list = /times|serif|roman|georgia|garamond/i.test(font) && !/sans/i.test(font) ? (bold ? TIMES_B : TIMES) : bold ? HELV_B : HELV;
  let w = cache.get(list); if (!w) cache.set(list, (w = list.split(",").map(Number)));
  return w[code - 32] ?? 556;
}
