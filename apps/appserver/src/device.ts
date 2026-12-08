import { createServer } from "node:net";
createServer((s) => s.end("DEVICE READY\n")).listen(4000);
