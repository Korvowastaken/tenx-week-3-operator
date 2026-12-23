// Reads prices out of a text for the evals. Written apart from the policy's own reader, so one mistake cannot hide in both.
export function amounts(text) {
  const out = []; for (const m of String(text ?? '').matchAll(/(?:(?:EUR|€|euros?)\s*)(\d{1,3}(?:[,. ]\d{3})+|\d+)(?:[.,]\d{1,2})?|(\d{1,3}(?:[,. ]\d{3})+|\d+)(?:[.,]\d{1,2})?\s*(?:EUR|€|euros?)/gi)) out.push(Number((m[1] ?? m[2]).replace(/[,. ]/g, '')));
  return out;
}
