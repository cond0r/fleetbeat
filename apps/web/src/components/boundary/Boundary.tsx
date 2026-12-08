import { Component, Suspense, useRef, type ReactNode, type RefObject } from "react";
import { notifyManager, type QueryKey } from "@tanstack/react-query";
import { TRPCClientError } from "@trpc/client";
import { useStore, type WritableAtom } from "jotai";
import { Button } from "@ui-sdk/react/button";
import { queryClient, reportRenderError } from "../../atoms/client.ts";
import "./boundary.css";

type Box = "card" | "table" | "tab" | "uptime" | "runs";
type Props = {
  queryKeys: QueryKey[];
  atoms?: WritableAtom<unknown, [], void>[];
  box?: Box;
  fallback?: ReactNode;
  children: ReactNode;
};
type CatchProps = {
  queryKeys: QueryKey[];
  refresh: () => void;
  box: string;
  region: RefObject<HTMLDivElement | null>;
  children: ReactNode;
};

export function Boundary({ queryKeys, atoms = [], box, fallback, children }: Props) {
  const boxClass = box ? ` box-${box}` : "";
  const store = useStore();
  const region = useRef<HTMLDivElement>(null);
  const refresh = () => {
    for (const a of atoms) store.set(a);
  };
  return (
    <div className="boundary" data-boundary tabIndex={-1} ref={region}>
      <Catch queryKeys={queryKeys} refresh={refresh} box={boxClass} region={region}>
        <Suspense
          fallback={
            fallback === undefined ? (
              <div className={`skeleton${boxClass}`} role="status" aria-label="Loading" />
            ) : (
              fallback
            )
          }
        >
          {children}
        </Suspense>
      </Catch>
    </div>
  );
}

class Catch extends Component<CatchProps, { error: Error | null }> {
  state: { error: Error | null } = { error: null };
  refocus = false;
  unmounted = false;
  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }
  componentDidCatch(error: unknown) {
    if (!(error instanceof TRPCClientError)) reportRenderError(error);
  }
  componentDidUpdate() {
    if (!this.refocus) return;
    this.refocus = false;
    this.props.region.current?.focus();
  }
  componentWillUnmount() {
    this.unmounted = true;
  }
  retry = () => {
    void Promise.all(this.props.queryKeys.map((queryKey) => queryClient.resetQueries({ queryKey })))
      .then(() =>
        // queued behind the observers' batched notifications, so the query atoms hold the refetched result
        notifyManager.schedule(() => {
          if (this.unmounted) return;
          this.refocus = this.props.region.current?.contains(document.activeElement) ?? false;
          this.props.refresh();
          this.setState({ error: null });
        }),
      )
      .catch(() => {});
  };
  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className={`boundary-error${this.props.box}`} role="alert">
        <p className="err">Could not load: {error.message}</p>
        <Button onClick={this.retry}>Retry</Button>
      </div>
    );
  }
}
