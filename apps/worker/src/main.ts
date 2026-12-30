import http from "node:http";
import pg from "pg";
import amqp from "amqplib";
import client from "prom-client";
import { pino } from "pino";
import { handleJob, type JobStore } from "./process.js";

const log = pino({ base: { service: "worker", version: process.env.APP_VERSION ?? "dev" } });
const env = (n: string, d?: string) => {
  const v = process.env[n] ?? d;
  if (v === undefined) throw new Error(`Missing env ${n}`);
  return v;
};

const registry = new client.Registry();
client.collectDefaultMetrics({ register: registry });
const jobs = new client.Counter({ name: "worker_jobs_total", help: "Jobs handled", labelNames: ["outcome"], registers: [registry] });
const duration = new client.Histogram({ name: "worker_job_duration_seconds", help: "Job duration", buckets: [0.01, 0.05, 0.1, 0.5, 1, 2, 5], registers: [registry] });

const pool = new pg.Pool({ connectionString: env("DATABASE_URL"), max: 3 });
const store: JobStore = {
  start: async (id) => {
    const r = await pool.query(
      "UPDATE tasks SET status='PROCESSING', attempts=attempts+1, updated_at=now() WHERE id=$1 AND status <> 'COMPLETED' RETURNING payload, attempts",
      [id],
    );
    return r.rows[0] ?? null;
  },
  complete: async (id, result) => {
    await pool.query("UPDATE tasks SET status='COMPLETED', result=$2, updated_at=now() WHERE id=$1", [id, result]);
  },
  fail: async (id, error, final) => {
    await pool.query("UPDATE tasks SET status=$2, result=$3, updated_at=now() WHERE id=$1", [id, final ? "FAILED" : "RETRYING", error]);
  },
};

const QUEUE = "tasks";
const RETRY = "tasks.retry";
const DLQ = "tasks.dlq";
let ready = false;

const run = async () => {
  const conn = await amqp.connect(env("AMQP_URL"));
  const ch = await conn.createChannel();
  await ch.assertQueue(QUEUE, { durable: true });
  // Failed messages wait 5 s in the retry queue, then dead-letter back to the main queue.
  await ch.assertQueue(RETRY, { durable: true, arguments: { "x-message-ttl": 5000, "x-dead-letter-exchange": "", "x-dead-letter-routing-key": QUEUE } });
  await ch.assertQueue(DLQ, { durable: true });
  await ch.prefetch(Number(env("PREFETCH", "1")));
  const failRate = Number(env("WORKER_FAIL_RATE", "0"));

  const { consumerTag } = await ch.consume(QUEUE, async (msg) => {
    if (!msg) return;
    const end = duration.startTimer();
    try {
      const { id } = JSON.parse(msg.content.toString());
      const outcome = await handleJob(Number(id), store, { failRate });
      if (outcome === "retry") ch.sendToQueue(RETRY, msg.content, { persistent: true });
      if (outcome === "dead-letter") ch.sendToQueue(DLQ, msg.content, { persistent: true });
      jobs.inc({ outcome });
      log.info({ id, outcome }, "job handled");
      ch.ack(msg);
    } catch (e) {
      log.error({ err: (e as Error).message }, "job error, requeueing");
      ch.nack(msg, false, true);
    } finally {
      end();
    }
  });
  ready = true;
  log.info("worker consuming");

  const shutdown = async () => {
    log.info("shutting down");
    ready = false;
    await ch.cancel(consumerTag).catch(() => {});
    setTimeout(async () => { await conn.close().catch(() => {}); await pool.end(); process.exit(0); }, 1000);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
  conn.on("close", () => { log.error("rabbitmq connection closed"); process.exit(1); });
};

http.createServer(async (req, res) => {
  if (req.url === "/metrics") { res.setHeader("content-type", registry.contentType); res.end(await registry.metrics()); return; }
  if (req.url === "/healthz") { res.statusCode = ready ? 200 : 503; res.end(ready ? "ok" : "starting"); return; }
  res.statusCode = 404; res.end();
}).listen(Number(env("METRICS_PORT", "9100")));

const start = async () => {
  for (let i = 0; ; i++) {
    try { await run(); return; } catch (e) {
      if (i > 30) throw e;
      log.warn({ err: (e as Error).message }, "dependencies not ready, retrying");
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
};
start().catch((e) => { log.fatal({ err: (e as Error).message }, "startup failed"); process.exit(1); });
