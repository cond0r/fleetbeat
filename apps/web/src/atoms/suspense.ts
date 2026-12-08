import { atom, type Atom } from "jotai";
import type { AtomWithSuspenseQueryResult } from "jotai-tanstack-query";

type Query<T, E> = Atom<AtomWithSuspenseQueryResult<T, E>>;
type Result<T, E> = Awaited<AtomWithSuspenseQueryResult<T, E>>;
const isPending = <R>(v: R | Promise<R>): v is Promise<R> => v instanceof Promise;

export function suspendData<T, E>(q: Query<T, E>): Atom<T | Promise<T>>;
export function suspendData<T, E, U>(q: Query<T, E>, pick: (data: T) => U): Atom<U | Promise<U>>;
export function suspendData<T, E, U>(q: Query<T, E>, pick?: (data: T) => U) {
  const select = (r: Result<T, E>) => {
    if (r.data === undefined) throw r.error;
    return pick ? pick(r.data) : r.data;
  };
  return atom((get) => {
    const r = get(q);
    return isPending(r) ? r.then(select) : select(r);
  });
}

export function peekData<T, E, F>(q: Query<T, E>, fallback: F): Atom<T | F>;
export function peekData<T, E, F, U>(q: Query<T, E>, fallback: F, pick: (r: Result<T, E>) => U): Atom<U | F>;
export function peekData<T, E, F, U>(q: Query<T, E>, fallback: F, pick?: (r: Result<T, E>) => U) {
  return atom((get) => {
    let r: Result<T, E> | Promise<Result<T, E>>;
    try {
      r = get(q);
    } catch {
      return fallback;
    }
    if (isPending(r) || r.data === undefined) return fallback;
    return pick ? pick(r) : r.data;
  });
}
