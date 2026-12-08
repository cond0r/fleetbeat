import { atom } from "jotai";
import { atomFamily } from "jotai-family";
import type { Annotation } from "../collab.ts";

type DetectionStats = { total: number; building: number; vehicle: number; truncated: boolean };

export const annotationIdsAtom = atom<string[]>([]);
export const annotationAtom = atomFamily((_id: string) => atom<Annotation | null>(null));
export const detectionStatsAtom = atom<DetectionStats | null>(null);
