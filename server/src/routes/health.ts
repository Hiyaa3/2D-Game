import type { FastifyInstance } from "fastify";

export async function healthRoutes(app: FastifyInstance): Promise<void> {
  app.get("/health", async (_req, reply) => {
    try {
      await app.prisma.$queryRaw`SELECT 1`;
      return { status: "ok", db: "ok", time: new Date().toISOString() };
    } catch {
      return reply
        .code(503)
        .send({ status: "degraded", db: "down", time: new Date().toISOString() });
    }
  });
}
