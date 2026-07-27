export const YEAR_OPTIONS = Array.from({ length: 2100 - 1900 + 1 }, (_, i) => String(1900 + i));

export function isYearOption(value) {
  return YEAR_OPTIONS.includes(String(value));
}
