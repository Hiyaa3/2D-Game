import Fastify, { type FastifyInstance } from "fastify";
import { registerAuth } from "./plugins/auth.js";
import { registerErrorHandler } from "./plugins/errors.js";
import { registerPrisma } from "./plugins/prisma.js";
import { authRoutes } from "./routes/auth.js";
import { gameRoutes } from "./routes/game.js";
import { healthRoutes } from "./routes/health.js";
import { raidRoutes } from "./routes/raids.js";
import { SIM_CLI_DLL, simCliBuilt, type Replayer } from "./services/simCli.js";

export async function buildApp(
  opts: { logger?: boolean; replay?: Replayer } = {},
): Promise<FastifyInstance> {
  const app = Fastify({ logger: opts.logger ?? true });
  if (!simCliBuilt()) {
    app.log.warn(
      `sim-cli is not built (${SIM_CLI_DLL} is missing); raid finishes will fail. Run: npm run sim:build`,
    );
  }

  registerErrorHandler(app);
  await registerPrisma(app);
  await registerAuth(app);

  await app.register(healthRoutes);
  await app.register(authRoutes);
  await app.register(gameRoutes);
  await app.register(raidRoutes, { replay: opts.replay });

  return app;
}
