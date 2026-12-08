import { useState } from "react";

import { SURVEY } from "../survey.ts";

export function Join({ onJoin, refused }: { onJoin: (name: string, token: string) => void; refused: boolean }) {
  const [name, setName] = useState("");
  const [token, setToken] = useState("");
  return (
    <div className="join-page">
      <main className="join">
        <div className="join-head">
          <div className="join-icon" aria-hidden="true">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <circle cx="11" cy="11" r="7" />
              <path d="M21 21l-4.3-4.3" strokeLinecap="round" />
              <circle cx="11" cy="11" r="2.5" fill="currentColor" stroke="none" />
            </svg>
          </div>
          <div>
            <h1>Shared map viewer</h1>
            <span className="join-survey">Survey {SURVEY}</span>
          </div>
        </div>
        <p className="muted">Open a second window to pan, zoom, and annotate the map together in real time.</p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim() && token) onJoin(name.trim(), token);
          }}
        >
          <label>
            Your name
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Dr. Elena"
              required
              maxLength={30}
            />
          </label>
          <label>
            Access token
            <input
              type="password"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder="Enter room token"
              required
            />
          </label>
          <button type="submit" className="primary">
            Open map
          </button>
          {refused && (
            <p className="err" role="alert">
              Access token refused
            </p>
          )}
        </form>
      </main>
    </div>
  );
}
