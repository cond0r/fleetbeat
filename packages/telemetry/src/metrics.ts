type Labels = Record<string, string>;
type Sample = [Labels, number];

const escape = (v: string) => v.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");
const render = (labels: Labels, extra: Labels = {}) => {
  const all = Object.entries({ ...labels, ...extra });
  return all.length ? `{${all.map(([k, v]) => `${k}="${escape(v)}"`).join(",")}}` : "";
};
const keyOf = (labels: Labels) => JSON.stringify(Object.entries(labels).sort(([a], [b]) => a.localeCompare(b)));

export function createRegistry() {
  const writers: (() => Promise<string[]>)[] = [];
  const header = (name: string, help: string, type: string) => [`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`];

  return {
    counter(name: string, help: string) {
      const series = new Map<string, Sample>();
      writers.push(async () => [
        ...header(name, help, "counter"),
        ...[...series.values()].map(([l, v]) => `${name}${render(l)} ${v}`),
      ]);
      return {
        inc(labels: Labels, by = 1) {
          const k = keyOf(labels);
          const s = series.get(k) ?? [labels, 0];
          s[1] += by;
          series.set(k, s);
        },
      };
    },

    histogram(name: string, help: string, buckets: number[]) {
      const bounds = [...new Set(buckets)].sort((a, b) => a - b);
      const series = new Map<string, { labels: Labels; counts: number[]; sum: number; count: number }>();
      writers.push(async () => [
        ...header(name, help, "histogram"),
        ...[...series.values()].flatMap(({ labels, counts, sum, count }) => [
          ...bounds.map((b, i) => `${name}_bucket${render(labels, { le: String(b) })} ${counts[i]}`),
          `${name}_bucket${render(labels, { le: "+Inf" })} ${count}`,
          `${name}_sum${render(labels)} ${sum}`,
          `${name}_count${render(labels)} ${count}`,
        ]),
      ]);
      return {
        observe(labels: Labels, value: number) {
          const k = keyOf(labels);
          const s = series.get(k) ?? { labels, counts: bounds.map(() => 0), sum: 0, count: 0 };
          bounds.forEach((b, i) => {
            if (value <= b) s.counts[i]++;
          });
          s.sum += value;
          s.count++;
          series.set(k, s);
        },
      };
    },

    gauge(name: string, help: string, collect: () => Promise<Sample[]>) {
      writers.push(async () => {
        try {
          return [...header(name, help, "gauge"), ...(await collect()).map(([l, v]) => `${name}${render(l)} ${v}`)];
        } catch {
          return header(name, help, "gauge");
        }
      });
    },

    async render(): Promise<string> {
      return `${(await Promise.all(writers.map((w) => w()))).flat().join("\n")}\n`;
    },
  };
}

export type Registry = ReturnType<typeof createRegistry>;
