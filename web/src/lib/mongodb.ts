import dns from "node:dns";
import { MongoClient, Db } from "mongodb";

// Only override DNS resolvers in local Windows dev (or when explicitly opted in)
// so cloud/containerized deployments use platform DNS cleanly.
const shouldOverrideDns =
  process.env.MONGODB_FORCE_PUBLIC_DNS === "true" ||
  (process.platform === "win32" && process.env.NODE_ENV !== "production");

if (shouldOverrideDns) {
  try {
    dns.setServers(["8.8.8.8", "1.1.1.1"]);
    if (typeof dns.setDefaultResultOrder === "function") {
      dns.setDefaultResultOrder("ipv4first");
    }
  } catch {
    // Graceful fallback
  }
}

const uri = process.env.MONGODB_DIRECT_URI || process.env.MONGODB_URI;
const dbName = process.env.MONGODB_DB_NAME || "reelflow";

const options = {
  serverSelectionTimeoutMS: 8000,
  connectTimeoutMS: 8000,
};

declare global {
  var _mongoClientPromise: Promise<MongoClient> | undefined;
}

async function connectFreshClient(): Promise<MongoClient> {
  if (!uri) {
    throw new Error("MONGODB_URI environment variable is missing.");
  }
  if (shouldOverrideDns) {
    try {
      dns.setServers(["8.8.8.8", "1.1.1.1"]);
    } catch {}
  }
  const client = new MongoClient(uri, options);
  return await client.connect();
}

export function getClientPromise(): Promise<MongoClient> {
  if (!uri) {
    throw new Error("MONGODB_URI environment variable is missing.");
  }

  if (!global._mongoClientPromise) {
    global._mongoClientPromise = connectFreshClient().catch((err) => {
      // Clear cached rejection so future requests can retry cleanly
      global._mongoClientPromise = undefined;
      throw err;
    });
  }

  return global._mongoClientPromise;
}

export async function getClient(): Promise<MongoClient> {
  try {
    return await getClientPromise();
  } catch {
    // Retry once with fresh connection
    global._mongoClientPromise = undefined;
    return await getClientPromise();
  }
}

export async function getDb(name = dbName): Promise<Db> {
  const client = await getClient();
  return client.db(name);
}

export default getClientPromise();
