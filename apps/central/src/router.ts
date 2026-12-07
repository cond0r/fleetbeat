import { agentRouter } from "./routes/agent.ts";
import { commandsRoutes } from "./routes/commands.ts";
import { historyRoutes } from "./routes/history.ts";
import { sitesRoutes } from "./routes/sites.ts";
import { problemsRoutes } from "./routes/problems.ts";
import { scenariosRoutes } from "./routes/scenarios.ts";
import { statusRoutes } from "./routes/status.ts";
import { router } from "./trpc.ts";

export type { Context } from "./trpc.ts";
export { COMMAND_EXPIRY_MIN } from "./routes/agent.ts";
export { HEARTBEAT_S, historyTz } from "./routes/history.ts";
export { CLIENT_ERRORS_PER_MIN } from "./routes/problems.ts";

export const appRouter = router({
  agent: agentRouter,
  ...sitesRoutes,
  ...commandsRoutes,
  ...historyRoutes,
  ...problemsRoutes,
  ...statusRoutes,
  ...scenariosRoutes,
});

export type AppRouter = typeof appRouter;
