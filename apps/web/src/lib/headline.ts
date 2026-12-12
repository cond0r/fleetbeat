export function headline(c: { green: number; yellow: number; red: number }, unsteady = 0) {
  const total = c.green + c.yellow + c.red,
    bad = c.yellow + c.red;
  if (!total) return "Fleet";
  if (!bad && unsteady) return `${unsteady} site${unsteady === 1 ? "" : "s"} unsteady in the last 12 min`;
  if (!bad) return total === 1 ? "The site is healthy" : `All ${total} sites healthy`;
  return bad === 1 ? "1 site needs attention" : `${bad} sites need attention`;
}
