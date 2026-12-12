import "dotenv/config";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

const jwtSecret = required("JWT_SECRET");
if (process.env.NODE_ENV === "production" && (jwtSecret === "change-me" || jwtSecret.length < 32)) {
  throw new Error("JWT_SECRET must be a random value of at least 32 characters in production");
}

export const env = {
  databaseUrl: required("DATABASE_URL"),
  jwtSecret,
  port: Number(process.env.PORT ?? 3000),
  host: process.env.HOST ?? "0.0.0.0",
};

/** How long a login token stays valid. The client logs in again with its device ID when it expires. */
export const TOKEN_TTL = process.env.TOKEN_TTL ?? "30d";
