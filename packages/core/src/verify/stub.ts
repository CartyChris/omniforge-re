/** A line that marks unfinished or elided code (TODO stubs, "rest unchanged", lorem ipsum, not-implemented throws). */
const STUB = /(?:\/\/|#|\/\*|<!--)\s*(?:TODO|FIXME)\b(?![^\n]*\(\w+\))|(?:\/\/|\/\*|#|<!--)\s*(?:\.{3}|…)\s*(?:rest|remaining|existing|unchanged|other)\b|\blorem ipsum\b|throw new Error\(\s*["'`]not implemented|raise NotImplementedError|\bunimplemented!\(|placeholder (?:text|content|implementation)/i;
export const findStub = (text: string): string | undefined => text.split(/\r?\n/).find((l) => STUB.test(l))?.trim();
