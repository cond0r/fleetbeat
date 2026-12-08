import { open } from "node:fs/promises";

const BLOCK = Buffer.alloc(4096);

export async function dbWritable(probe: string) {
  try {
    const fh = await open(probe, "w");
    try {
      await fh.write(BLOCK);
      await fh.sync();
    } finally {
      await fh.close();
    }
    return true;
  } catch {
    return false;
  }
}
