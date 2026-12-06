// Emojis and other characters outside the BMP are two UTF-16 units (a surrogate pair).
// Cutting a string between them leaves half an emoji (a lone surrogate): JSON.stringify
// writes it as "\ud83d" and strict JSON parsers (the MCP client) reject the whole message.

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** Replaces half emojis with U+FFFD so the text is always valid Unicode. */
export const wellFormedText = (text: string) => text.replace(LONE_SURROGATE, '�');

/** Cuts text to at most `max` UTF-16 units (ellipsis included) without splitting an emoji. */
export const truncateText = (text: string, max: number, ellipsis = '') => {
  if (text.length <= max) return text;
  let end = Math.max(0, max - ellipsis.length);
  const last = text.charCodeAt(end - 1);
  if (end > 0 && last >= 0xd800 && last <= 0xdbff) end -= 1;
  return `${text.slice(0, end)}${ellipsis}`;
};

/** JSON copy of a value with every string value made well-formed. */
export const wellFormedJson = <T>(value: T): T => {
  const json = JSON.stringify(value, (_key, item) => (typeof item === 'string' ? wellFormedText(item) : item));
  return json === undefined ? value : JSON.parse(json);
};
