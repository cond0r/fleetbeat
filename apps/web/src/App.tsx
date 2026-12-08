import { useAtomValue } from "jotai";
import { hasSessionAtom, SESSION_KEY, sessionStateAtom } from "./atoms/session.ts";
import { Boundary } from "./components/boundary/Boundary.tsx";
import { Login } from "./components/login/Login.tsx";
import { Dashboard } from "./components/dashboard/Dashboard.tsx";
import { Palette } from "./components/palette/Palette.tsx";

const SESSION_KEYS = [SESSION_KEY];

export function App() {
  return (
    <>
      <Boundary queryKeys={SESSION_KEYS} fallback={null}>
        <SessionProbe />
      </Boundary>
      <SessionGate />
    </>
  );
}

function SessionProbe() {
  useAtomValue(hasSessionAtom);
  return null;
}

function SessionGate() {
  const state = useAtomValue(sessionStateAtom);
  if (state === "out") return <Login />;
  return (
    <>
      <Dashboard />
      {state === "in" && <Palette />}
    </>
  );
}
