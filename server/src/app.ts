import Fastify, { type FastifyInstance } from "fastify";
import { registerAuth } from "./plugins/auth.js";
import { registerErrorHandler } from "./plugins/errors.js";
import { registerPrisma } from "./plugins/prisma.js";
import { authRoutes } from "./routes/auth.js";
import { gameRoutes } from "./routes/game.js";
import { healthRoutes } from "./routes/health.js";

export async function buildApp(opts: { logger?: boolean } = {}): Promise<FastifyInstance> {
  const app = Fastify({ logger: opts.logger ?? true });

  registerErrorHandler(app);
  await registerPrisma(app);
  await registerAuth(app);

  await app.register(healthRoutes);
  await app.register(authRoutes);
  await app.register(gameRoutes);

  return app;
}
