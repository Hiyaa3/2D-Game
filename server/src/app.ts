import Fastify, { type FastifyInstance } from "fastify";
import { registerPrisma } from "./plugins/prisma.js";
import { healthRoutes } from "./routes/health.js";

export async function buildApp(opts: { logger?: boolean } = {}): Promise<FastifyInstance> {
  const app = Fastify({ logger: opts.logger ?? true });

  await registerPrisma(app);
  await app.register(healthRoutes);

  return app;
}
