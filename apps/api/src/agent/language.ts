/**
 * Is this message Hinglish or Hindi? Used only to choose the wording of fixed, server-written replies; it has no say in what happens.
 * Words that are also common English ("do", "hi", "to") are deliberately left out.
 */
const HINGLISH = /\b(haan|haanji|nahi|nahin|theek|thik|karo|kardo|kar|mera|meri|mujhe|chahiye|mangao|mangwao|dikhao|batao|bhai|yaar|khana|teekha|andar|wala|kuch|rehne|mat)\b/i;
/** An explicit per-turn instruction: models tend to answer in English when the surrounding context is English. */
export function replyHint(text: string): string {
  if (/[\u0900-\u097f]/.test(text)) return "\nWrite your reply to the user in Hindi (Devanagari script).";
  return HINGLISH.test(text) ? "\nWrite your reply to the user in Hinglish (Hindi in Roman script), not in English." : "";
}
/** One fixed, server-written reply in the script and style the user wrote in. */
export const inUserLanguage = (said: string, english: string, hinglish: string, hindi: string): string =>
  /[\u0900-\u097f]/.test(said) ? hindi : HINGLISH.test(said) ? hinglish : english;
export const isHinglish = (text: string): boolean => /[\u0900-\u097f]/.test(text) || HINGLISH.test(text);
