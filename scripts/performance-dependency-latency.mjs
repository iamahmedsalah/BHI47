// Run from the API host with explicitly supplied service URLs. Do not log URIs.
import { createRequire } from "node:module";
import { performance } from "node:perf_hooks";

const require = createRequire(
  new URL("../apps/api/package.json", import.meta.url),
);
const { MongoClient } = require("mongodb");
const { Redis } = require("ioredis");
const redisUrl = process.env.REDIS_URL;
if (
  redisUrl &&
  !["redis", "localhost", "127.0.0.1", "[::1]"].includes(
    new URL(redisUrl).hostname,
  ) &&
  process.env.REDIS_ALLOW_EXTERNAL !== "true"
)
  throw Error("External Redis disabled");
if (!process.env.MONGODB_URI || !redisUrl)
  throw new Error("Supply MONGODB_URI and a Redis URL explicitly.");

async function sample(service, connect, ping, close) {
  try {
    const start = performance.now();
    await connect();
    const connectMs = Math.round(performance.now() - start);
    const durations = [];
    for (let i = 0; i < 30; i++) {
      const begin = performance.now();
      await ping();
      durations.push(performance.now() - begin);
    }
    durations.sort((a, b) => a - b);
    console.log(
      JSON.stringify({
        service,
        connectMs,
        samples: durations.length,
        p50Ms: Number(durations[14].toFixed(2)),
        p95Ms: Number(durations[28].toFixed(2)),
      }),
    );
  } catch {
    console.error(service + " connection or ping failed");
    process.exitCode = 1;
  } finally {
    await close();
  }
}

try {
  const mongo = new MongoClient(process.env.MONGODB_URI, {
    maxPoolSize: 1,
    serverSelectionTimeoutMS: 5000,
    socketTimeoutMS: 5000,
  });
  await sample(
    "mongodb",
    () => mongo.connect(),
    () => mongo.db().command({ ping: 1 }),
    () => mongo.close(),
  );
  const redis = new Redis(redisUrl, {
    lazyConnect: true,
    connectTimeout: 5000,
    commandTimeout: 5000,
    retryStrategy: () => null,
  });
  redis.on("error", () => {});
  await sample(
    "redis",
    () => redis.connect(),
    () => redis.ping(),
    () => redis.disconnect(),
  );
} catch {
  console.error(
    "Could not initialize service clients. Check the supplied settings.",
  );
  process.exitCode = 1;
}
