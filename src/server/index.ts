import Fastify from 'fastify';
import fastifyWebsocket from '@fastify/websocket';
import fastifyCors from '@fastify/cors';
import pg from 'pg';
import Stripe from 'stripe';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import { ChaosEngine } from '../crypto/chaosEngine';
import { AIPredicativeWorker } from '../ai/predictiveWorker';
import { MonitorAgent } from '../telemetry/monitorAgent';

const { Pool } = pg;
const fastify = Fastify({ logger: true });

// REGISTER NETWORKING PLUGINS
fastify.register(fastifyCors, { origin: "*", methods: ["GET", "POST"] });
fastify.register(fastifyWebsocket);

// Dynamic dynamic injection to prevent container compilation path errors
// @ts-ignore
fastify.register(require('@fastify/formbody'));

const pool = new Pool({
  connectionString: process.env.DATABASE_URL || "postgresql://postgres:postgres@localhost:5432/nexora_gravity?schema=public"
});

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY || 'sk_test_mock_secret_key_123', { apiVersion: '2023-10-16' as any });
function requiredSecret(name: string): string {
  const value = process.env[name];
  if (!value || Buffer.byteLength(value, "utf8") < 32) {
    throw new Error(name + " must be configured with at least 32 bytes");
  }
  return value;
}
const MASTER_SECRET = requiredSecret("MASTER_SECRET");
const JWT_SECRET = requiredSecret("JWT_SECRET");
if (MASTER_SECRET === JWT_SECRET) throw new Error("MASTER_SECRET and JWT_SECRET must differ");
const BLACKLISTED_DEVICES = new Set<string>(); 

interface TelemetryPayload {
  apiKey?: string;
  action?: string;
  deviceFingerprint: string;
  gyroWobble?: number;
  lightFrequency?: number;
  clockDrift?: number;
  token?: string;
}

// Dashboard streaming is disabled until tenant-scoped authentication is implemented.

// ─── AUTH ROUTE 1: ENTERPRISE SIGNUP & API KEY GENERATION ───
fastify.post('/v1/auth/signup', async (request, reply) => {
  const { companyName, email, password } = request.body as any;
  try {
    if (!companyName || !email || !password) {
      return reply.status(400).send({ status: "ERROR", message: "Missing required registration parameters." });
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    const generatedApiKey = 'nxr_live_' + crypto.randomBytes(24).toString('hex');
    const clientId = crypto.randomUUID();

    await pool.query(
      'INSERT INTO "EnterpriseClient" (id, "companyName", email, password, "apiKey") VALUES ($1, $2, $3, $4, $5)',
      [clientId, companyName, email, hashedPassword, generatedApiKey]
    );

    const token = jwt.sign({ clientId, email }, JWT_SECRET, { expiresIn: '7d' });
    return reply.status(201).send({ status: "SUCCESS", token, apiKey: generatedApiKey, companyName });
  } catch (err: any) {
    fastify.log.error("Signup internal crash:", err.message);
    return reply.status(400).send({ status: "ERROR", message: "Email registration collision or schema constraint fault." });
  }
});

// ─── AUTH ROUTE 2: ENTERPRISE PORTAL LOGIN ───
fastify.post('/v1/auth/login', async (request, reply) => {
  const { email, password } = request.body as any;
  try {
    const userQuery = await pool.query('SELECT * FROM "EnterpriseClient" WHERE email = $1 LIMIT 1', [email]);
    const client = userQuery.rows[0]; // FIXED: Extract singular index mapping object array element

    if (!client || !(await bcrypt.compare(password, client.password))) {
      return reply.status(401).send({ status: "UNAUTHORIZED", message: "Invalid profile credentials." });
    }

    const token = jwt.sign({ clientId: client.id, email: client.email }, JWT_SECRET, { expiresIn: '7d' });
    return reply.status(200).send({ status: "SUCCESS", token, apiKey: client.apiKey, companyName: client.companyName, balanceMetricUnits: client.balanceCents.toString() });
  } catch (err: any) {
    return reply.status(500).send({ status: "ERROR", message: "Internal Auth Gateway Timeout" });
  }
});

// ─── ENDPOINT 3: REAL-TIME STREAM CONNECTOR ───
fastify.register(async function (fastify) {
  fastify.get('/gravity-stream', { websocket: true }, (connection, req) => {
    const isDashboardClient = req.query && (req.query as any).dashboard === 'true';
    if (isDashboardClient) {
      connection.close(1008, "Dashboard authorization required");
      return;
    }

    connection.on('message', async (message) => {
      let clientDb;
      try {
        const payload: TelemetryPayload = JSON.parse(message.toString());
        const { apiKey, action, deviceFingerprint, gyroWobble, lightFrequency, clockDrift, token } = payload;

        if (action === "MANUAL_BAN_OVERRIDE") {
          connection.send(JSON.stringify({ status: "REJECTED", reason: "Administrative action disabled" }));
          return;
        }

        if (BLACKLISTED_DEVICES.has(deviceFingerprint)) {
          connection.send(JSON.stringify({ status: "BLOCKED", reason: "Device blacklisted." }));
          connection.terminate();
          return;
        }

        const clientCheck = await pool.query('SELECT * FROM "EnterpriseClient" WHERE "apiKey" = $1 LIMIT 1', [apiKey]);
        const client = clientCheck.rows[0]; // FIXED: Extract singular index mapping object array element

        if (!client) {
          connection.send(JSON.stringify({ status: "REJECTED", reason: "Unauthorized API Key" }));
          return;
        }

        if (BigInt(client.balanceCents) <= 0n) {
          connection.send(JSON.stringify({ status: "REJECTED", reason: "Insufficient Infrastructure Credits" }));
          return;
        }

        const isBotSignature = AIPredicativeWorker.shouldIsolateDevice({ gyroWobble: gyroWobble || 0, lightFrequency: lightFrequency || 0, clockDrift: clockDrift || 0 });
        if (isBotSignature) {
          BLACKLISTED_DEVICES.add(deviceFingerprint);
          connection.send(JSON.stringify({ status: "BANNED", reason: "AI firewall block." }));
          return;
        }

        const isHuman = ChaosEngine.verifyPresence(token || "", { gyroWobble: gyroWobble || 0, lightFrequency: lightFrequency || 0, clockDrift: clockDrift || 0 }, MASTER_SECRET);

        clientDb = await pool.connect();
        await clientDb.query('BEGIN');

        await clientDb.query(
          'INSERT INTO "ValidationLog" (id, "enterpriseClientId", "deviceFingerprint", "isHuman", "chaosHash", "revenueGenerated", "timestamp") VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, NOW())',
          [client.id, deviceFingerprint, isHuman, token, 0.00001]
        );

        const updateLedger = await clientDb.query(
          'UPDATE "EnterpriseClient" SET "balanceCents" = "balanceCents" - 1 WHERE id = $1 AND "balanceCents" > 0 RETURNING *',
          [client.id]
        );
        
        if (updateLedger.rowCount !== 1) throw new Error("Insufficient credits");
        await clientDb.query('COMMIT');
        const updatedClient = updateLedger.rows[0]; // FIXED: Extract singular index mapping object array element

        console.log(`[💸 SECURED] ${updatedClient.companyName} | Balance Units: ${updatedClient.balanceCents}`);

        const responsePacket = { 
          status: "SUCCESS", 
          authenticated: isHuman, 
          deviceFingerprint: deviceFingerprint,
          balanceMetricUnits: updatedClient.balanceCents.toString()
        };

        connection.send(JSON.stringify(responsePacket));

      } catch (err) {
        if (clientDb) await clientDb.query('ROLLBACK');
        connection.send(JSON.stringify({ status: "ERROR", error: "Internal processing crash." }));
      } finally {
        if (clientDb) clientDb.release();
      }
    });
  });
});

fastify.post('/v1/billing/webhook', async (_request, reply) => {
  return reply.status(503).send({ status: "UNAVAILABLE", message: "Verified billing integration required" });
});

const start = async () => {
  try {
    const port = Number(process.env.PORT) || 8080;
    await fastify.listen({ port, host: '0.0.0.0' });
    console.log(`\n🚀 NEXORA GRAVITY RUNNING LIVE ON GLOBAL CLOUD NETWORKS`);
    console.log(`========================================================================`);
    
    await pool.query(`
      CREATE TABLE IF NOT EXISTS "EnterpriseClient" (
        id UUID PRIMARY KEY,
        "companyName" TEXT NOT NULL,
        email TEXT UNIQUE NOT NULL,
        password TEXT NOT NULL,
        "apiKey" TEXT UNIQUE NOT NULL,
        "balanceCents" BIGINT DEFAULT 500000,
        "createdAt" TIMESTAMP WITH TIME ZONE DEFAULT NOW()
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS "ValidationLog" (
        id UUID PRIMARY KEY,
        "enterpriseClientId" UUID REFERENCES "EnterpriseClient"(id),
        "deviceFingerprint" TEXT NOT NULL,
        "isHuman" BOOLEAN NOT NULL,
        "chaosHash" TEXT NOT NULL,
        "revenueGenerated" DOUBLE PRECISION DEFAULT 0.00001,
        timestamp TIMESTAMP WITH TIME ZONE DEFAULT NOW()
      );
    `);

    await pool.query('CREATE INDEX IF NOT EXISTS idx_enterprise_apikey ON "EnterpriseClient"("apiKey");');
    await pool.query('CREATE INDEX IF NOT EXISTS idx_validation_device ON "ValidationLog"("deviceFingerprint");');
    
    setInterval(() => {
      MonitorAgent.sampleSystemVitals();
    }, 60000); // Sample every 60 seconds

  } catch (err) {
    fastify.log.error(err);
    process.exit(1);
  } 
};

start();