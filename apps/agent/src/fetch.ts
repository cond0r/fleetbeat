export type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export const timeoutFetch =
  (ms: number, f: Fetch = fetch): Fetch =>
  (input, init) => {
    const timeout = AbortSignal.timeout(ms);
    return f(input, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout });
  };
