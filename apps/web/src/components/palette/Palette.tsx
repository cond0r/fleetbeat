import { useState } from "react";
import { useAtomValue } from "jotai";
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from "@ui-sdk/react/command";
import { createDialogController, Dialog, DialogBackdrop, DialogContent, DialogTitle } from "@ui-sdk/react/dialog";
import { useShortcut } from "@ui-sdk/react/shortcuts";
import { sitesAtom } from "../../atoms/sites.ts";
import { paletteItems, runPaletteItem } from "./items.ts";

export function Palette() {
  const [palette] = useState(() => createDialogController());
  useShortcut("mod+k", () => void palette.open());
  useShortcut("/", () => document.querySelector<HTMLInputElement>('input[aria-label="Search sites"]')?.focus());
  return (
    <Dialog controller={palette}>
      <DialogBackdrop />
      <DialogContent className="palette">
        <DialogTitle>Command palette</DialogTitle>
        <PaletteCommands
          onAction={(value) => {
            palette.close();
            void runPaletteItem(value);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}

function PaletteCommands({ onAction }: { onAction: (value: string) => void }) {
  const sites = useAtomValue(sitesAtom);
  return (
    <Command onAction={onAction}>
      <CommandInput aria-label="Search commands" placeholder="Site name or id…" />
      <CommandEmpty>No matching site.</CommandEmpty>
      <CommandList>
        {paletteItems(sites).map((item) => (
          <CommandItem key={item.value} value={item.value} keywords={item.keywords}>
            {item.label}
          </CommandItem>
        ))}
      </CommandList>
    </Command>
  );
}
