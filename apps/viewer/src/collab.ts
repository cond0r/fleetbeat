import * as Y from "yjs";
import { HocuspocusProvider } from "@hocuspocus/provider";

const LOCAL = Symbol("local");
const COLORS = ["#d1495b", "#00798c", "#edae49", "#66a182", "#8d5a97", "#2e4057", "#e07a5f"];

export type Rect = { x: number; y: number; w: number; h: number };
export const KINDS = {
  urban: { label: "Urban", color: "#e03131" },
  outskirts: { label: "Outskirts", color: "#f08c00" },
  damage: { label: "Damage", color: "#7048e8" },
  other: { label: "Other", color: "#495057" },
} as const;
export type RegionKind = keyof typeof KINDS;
export type Annotation = Rect & {
  id: string;
  label: string;
  author: string;
  color: string;
  at: number;
  kind?: RegionKind;
};
export type Presence = {
  user: { name: string; color: string; role: "edit" | "view" };
  cursor: { x: number; y: number } | null;
  view: Rect | null;
  presenting?: boolean;
};
export type Session = { name: string; surveyId: string; sid: string };
export const roleOf = (p: HocuspocusProvider) => (p.authorizedScope === "read-write" ? "edit" : "view");

export function connect(s: Session, onDenied: () => void, WebSocketPolyfill?: typeof WebSocket) {
  const doc = new Y.Doc();
  const color = COLORS[doc.clientID % COLORS.length];
  const params = new URLSearchParams({ name: s.name, sid: s.sid });
  const provider: HocuspocusProvider = new HocuspocusProvider({
    url: `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/collab?${params}`,
    name: s.surveyId,
    document: doc,
    token: null,
    ...(WebSocketPolyfill && { WebSocketPolyfill }),
    onAuthenticationFailed: onDenied,
    onAuthenticated: () => provider.setAwarenessField("user", { name: s.name, color, role: roleOf(provider) }),
  });
  const annotations = doc.getArray<Y.Map<unknown>>("annotations");
  const undo = new Y.UndoManager(annotations, { trackedOrigins: new Set([LOCAL]) });
  return { doc, provider, annotations, undo, color };
}

export type Collab = ReturnType<typeof connect>;

export function addAnnotation(c: Collab, a: Omit<Annotation, "id" | "at">) {
  c.doc.transact(() => {
    const m = new Y.Map<unknown>();
    for (const [k, v] of Object.entries({ ...a, id: crypto.randomUUID(), at: Date.now() })) m.set(k, v);
    c.annotations.push([m]);
  }, LOCAL);
}

export function updateLabel(c: Collab, id: string, label: string) {
  c.doc.transact(() => {
    c.annotations
      .toArray()
      .find((m) => m.get("id") === id)
      ?.set("label", label.slice(0, 80));
  }, LOCAL);
}

export function updateKind(c: Collab, id: string, kind: RegionKind) {
  c.doc.transact(() => {
    const m = c.annotations.toArray().find((m) => m.get("id") === id);
    m?.set("kind", kind);
    m?.set("color", KINDS[kind].color);
  }, LOCAL);
}

export function removeAnnotation(c: Collab, id: string) {
  c.doc.transact(() => {
    const i = c.annotations.toArray().findIndex((m) => m.get("id") === id);
    if (i >= 0) c.annotations.delete(i, 1);
  }, LOCAL);
}

export const docBytes = (doc: Y.Doc) => Y.encodeStateAsUpdate(doc).byteLength;
