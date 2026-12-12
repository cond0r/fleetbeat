export const VISITOR_TTL_MS = 2000;

export function ttlCache<V>(
  load: (key: string) => Promise<V>,
  shouldEvict: (value: V) => boolean = () => false,
  maxEntries = 128,
) {
  const entries = new Map<string, { at: number; value: Promise<V> }>();

  return (key: string, maxAgeMs: number): Promise<V> => {
    const now = Date.now();
    const hit = entries.get(key);
    if (hit && now - hit.at <= maxAgeMs) return hit.value;
    if (entries.size >= maxEntries) {
      const oldest = entries.keys().next().value;
      if (oldest !== undefined) entries.delete(oldest);
    }
    const entry = { at: now, value: load(key) };
    entries.set(key, entry);
    void entry.value.then(
      (v) => {
        if (shouldEvict(v) && entries.get(key) === entry) entries.delete(key);
      },
      () => {
        if (entries.get(key) === entry) entries.delete(key);
      },
    );
    return entry.value;
  };
}
