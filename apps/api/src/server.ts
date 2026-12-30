import pg from "pg";
import amqp from "amqplib";
import { createApp, log, type Task } from "./app.js";

const env = (n: string, d?: string) => {
  const v = process.env[n] ?? d;
  if (v === undefined) throw new Error(`Missing env ${n}`);
  return v;
};

const QUEUE = "tasks";
const pool = new pg.Pool({ connectionString: env("DATABASE_URL"), max: 5 });

const migrate = async () => {
  await pool.query(`CREATE TABLE IF NOT EXISTS tasks (
    id SERIAL PRIMARY KEY,
    payload INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'QUEUED',
    attempts INTEGER NOT NULL DEFAULT 0,
    result TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
};

let channel: amqp.ConfirmChannel | undefined;
const connectRabbit = async () => {
  const conn = await amqp.connect(env("AMQP_URL"));
  conn.on("close", () => { channel = undefined; log.warn("rabbitmq connection closed"); setTimeout(() => connectRabbit().catch(retryRabbit), 2000); });
  conn.on("error", (e) => log.warn({ err: e.message }, "rabbitmq error"));
  const ch = await conn.createConfirmChannel();
  await ch.assertQueue(QUEUE, { durable: true });
  channel = ch;
  log.info("rabbitmq connected");
};
const retryRabbit = (e: Error) => { log.warn({ err: e.message }, "rabbitmq connect failed, retrying"); setTimeout(() => connectRabbit().catch(retryRabbit), 3000); };

const app = createApp({
  faultRate: Number(process.env.FAULT_RATE ?? 0),
  createTask: async (payload) => (await pool.query<Task>("INSERT INTO tasks (payload) VALUES ($1) RETURNING *", [payload])).rows[0],
  listTasks: async (limit) => (await pool.query<Task>("SELECT * FROM tasks ORDER BY id DESC LIMIT $1", [limit])).rows,
  getTask: async (id) => (await pool.query<Task>("SELECT * FROM tasks WHERE id = $1", [id])).rows[0] ?? null,
  publish: async (id) => {
    if (!channel) throw new Error("queue unavailable");
    channel.sendToQueue(QUEUE, Buffer.from(JSON.stringify({ id })), { persistent: true, contentType: "application/json" });
    await channel.waitForConfirms();
  },
  ready: async () => { await pool.query("SELECT 1"); return channel !== undefined; },
});

const start = async () => {
  for (let i = 0; ; i++) {
    try { await migrate(); break; } catch (e) {
      if (i > 30) throw e;
      log.warn({ err: (e as Error).message }, "database not ready, retrying");
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  await connectRabbit().catch(retryRabbit);
  const server = app.listen(Number(env("PORT", "8080")), () => log.info("api listening"));
  const shutdown = () => { log.info("shutting down"); server.close(() => pool.end().finally(() => process.exit(0))); };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
};
start().catch((e) => { log.fatal({ err: e.message }, "startup failed"); process.exit(1); });
