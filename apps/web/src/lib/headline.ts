export function headline(c: { green: number; yellow: number; red: number }) {
  const total = c.green + c.yellow + c.red,
    bad = c.yellow + c.red;
  if (!total) return "Fleet";
  if (!bad) return total === 1 ? "The site is healthy" : `All ${total} sites healthy`;
  return bad === 1 ? "1 site needs attention" : `${bad} sites need attention`;
}
