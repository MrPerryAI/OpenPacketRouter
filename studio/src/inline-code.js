/** A sentence with `commands` in it, split for showing: plain strings and {code} for each pair of backticks. */
export const inlineCode = text => String(text).split(/`([^`]+)`/).map((part, i) => i % 2 ? {code: part} : part).filter(Boolean);
