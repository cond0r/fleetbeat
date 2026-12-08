import { atom } from "jotai";
import { atomFamily } from "jotai-family";

export const hoveredRegionAtom = atom<string | null>(null);
export const isHoveredAtom = atomFamily((id: string) => atom((get) => get(hoveredRegionAtom) === id));
