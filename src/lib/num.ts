/**
 * onChange helper for number fields: an emptied field stays empty while the
 * user types (instead of snapping back to 0), so "0 → 500" just works.
 * Forms validate the final value when they are saved.
 */
export const num = (v: string): number => (v === '' ? ('' as unknown as number) : Number(v));
