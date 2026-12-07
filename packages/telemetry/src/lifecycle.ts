const flushers: (() => Promise<unknown>)[] = [];

export function onShutdown(flush: () => Promise<unknown>): void {
  flushers.push(flush);
}

export async function shutdown(): Promise<void> {
  await Promise.allSettled(flushers.map((flush) => flush()));
}
