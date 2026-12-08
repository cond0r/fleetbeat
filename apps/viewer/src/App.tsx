import { Component, useState, type ReactNode } from "react";
import type { Session } from "./collab.ts";
import { SURVEY } from "./survey.ts";
import { Join } from "./components/Join.tsx";
import { Room } from "./components/Room.tsx";

class RoomErrorBoundary extends Component<{ onLeave: () => void; children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };
  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <main className="join">
        <div className="card">
          <h1>Viewer error</h1>
          <p className="err">{this.state.error.message}</p>
          <div className="tools">
            <button className="primary" onClick={() => this.setState({ error: null })}>
              Retry
            </button>
            <button className="link" onClick={this.props.onLeave}>
              Leave room
            </button>
          </div>
        </div>
      </main>
    );
  }
}

export function App() {
  const [session, setSession] = useState<Session | null>(() => {
    localStorage.removeItem("sv-token");
    sessionStorage.removeItem("sv-token");
    const name = sessionStorage.getItem("sv-name"),
      sid = sessionStorage.getItem("sv-sid");
    return name && sid ? { name, sid, surveyId: SURVEY } : null;
  });
  const [refused, setRefused] = useState(false);
  if (!session)
    return (
      <Join
        refused={refused}
        onJoin={async (name, token) => {
          const res = await fetch("/api/session", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ token }),
          }).catch(() => null);
          const sid = res?.ok ? ((await res.json().catch(() => ({}))) as { sid?: string }).sid : undefined;
          if (!sid) return setRefused(true);
          sessionStorage.setItem("sv-name", name);
          sessionStorage.setItem("sv-sid", sid);
          setRefused(false);
          setSession({ name, sid, surveyId: SURVEY });
        }}
      />
    );
  const onDenied = () => {
    sessionStorage.removeItem("sv-name");
    sessionStorage.removeItem("sv-sid");
    setRefused(true);
    setSession(null);
  };
  const onLeave = () => {
    void fetch("/api/session", { method: "DELETE", headers: { "x-sv-session": session.sid } });
    sessionStorage.removeItem("sv-name");
    sessionStorage.removeItem("sv-sid");
    setSession(null);
  };
  return (
    <RoomErrorBoundary onLeave={onLeave}>
      <Room session={session} onDenied={onDenied} onLeave={onLeave} />
    </RoomErrorBoundary>
  );
}
