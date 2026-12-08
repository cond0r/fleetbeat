# viewer

Two people look at the same large aerial map. Pixels come as HTTP tiles, detection detections are fetched only for the visible area, and only small shared state (regions, labels, cursors, views, presenter) goes through Yjs + Hocuspocus.

```sh
bun install && bun run build
cd apps/viewer && VIEWER_TOKEN=demo-token VIEWER_VIEW_TOKEN=demo-view-token bun run start   # http://127.0.0.1:8710, open two windows
```

The server decides the role from the token: `VIEWER_TOKEN` can edit, `VIEWER_VIEW_TOKEN` opens read-only and the server drops its changes. The two tokens must differ: the viewer refuses to start when they are equal. The token is sent once to `/api/session`, which sets it as an `HttpOnly`, `SameSite=Strict` cookie (`Secure` behind HTTPS) under a session id of that tab, so page scripts never see it and each tab keeps its own role; it goes when the browser closes, and Leave clears only that tab's session.

Compression is on by default: the server sends SVG tiles, HTML and JS as zstd or gzip (a tile goes from 111 KB to about 7 KB). In production the same can sit in the proxy instead; `Caddyfile` shows it with `encode zstd gzip`.

## Re-renders, before and after Jotai

Measured in headless Chromium, two people in one survey, production builds of the viewer before Jotai (commit `846662a`) and after. The observer's page counts React commits, the components that rendered, and the elements React re-checked (by walking each committed fiber tree from the DevTools hook, the way React DevTools and React Scan do), plus main-thread script time from Chrome's performance metrics.

32 regions on the map:

| What happens | Before: commits · components · elements re-checked | After: commits · components · elements re-checked |
|---|---|---|
| Nothing, 3 s | 4 · 8 · 2,848 | 0 · 0 · 0 |
| The other person moves their cursor 100 times | 104 · 208 · 74,360 | 100 · 100 · 2,000 |
| You pan the map, 40 steps | 145 · 218 · 70,915 | 0 · 0 · 0 |
| The other person types a 20-letter label | 23 · 46 · 16,376 | 23 · 83 · 2,972 |

With 8 regions the same cursor test re-checked 34,424 elements before and 2,000 after: before, the cost grows with every region and person on screen; after, a cursor move costs the same at any size. Script time for 100 cursor moves went from 154 ms to 56 ms. Panning costs about the same script time either way (3.1 s before, 4.0 s after in one run each), because OpenSeadragon's tile drawing dominates it; what changed is that React does no work at all while panning.
