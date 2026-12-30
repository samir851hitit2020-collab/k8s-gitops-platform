import express, { type Request, type Response, type NextFunction } from "express";
import { pino } from "pino";
import { registry, httpRequests, httpDuration, tasksCreated } from "./metrics.js";

export const log = pino({ base: { service: "api", version: process.env.APP_VERSION ?? "dev" } });

export type Task = { id: number; payload: number; status: string; attempts: number; result: string | null; created_at: string; updated_at: string };

export interface Deps {
  createTask(payload: number): Promise<Task>;
  listTasks(limit: number): Promise<Task[]>;
  getTask(id: number): Promise<Task | null>;
  publish(id: number): Promise<void>;
  ready(): Promise<boolean>;
  faultRate: number; // share of /api requests that fail on purpose (canary demo)
}

export const createApp = (deps: Deps) => {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "10kb" }));

  app.use((req: Request, res: Response, next: NextFunction) => {
    const end = httpDuration.startTimer({ method: req.method });
    res.on("finish", () => {
      const route = req.route?.path ? `${req.baseUrl}${req.route.path}` : "unmatched";
      httpRequests.inc({ method: req.method, route, status: String(res.statusCode) });
      end({ route });
      if (res.statusCode >= 500) log.warn({ method: req.method, route, status: res.statusCode }, "request failed");
    });
    next();
  });

  app.get("/healthz", (_req, res) => { res.json({ ok: true }); });
  app.get("/readyz", async (_req, res) => {
    res.status((await deps.ready().catch(() => false)) ? 200 : 503).json({ ready: res.statusCode === 200 });
  });
  app.get("/metrics", async (_req, res) => {
    res.type(registry.contentType).send(await registry.metrics());
  });

  const api = express.Router();
  api.use((_req, res, next) => {
    if (deps.faultRate > 0 && Math.random() < deps.faultRate) {
      res.status(500).json({ message: "injected fault" });
      return;
    }
    next();
  });

  api.get("/version", (_req, res) => { res.json({ version: process.env.APP_VERSION ?? "dev" }); });

  api.post("/tasks", async (req, res, next) => {
    try {
      const count = Number(req.body?.count ?? 1);
      const payload = Number(req.body?.payload ?? 20000);
      if (!Number.isInteger(count) || count < 1 || count > 100) return void res.status(400).json({ message: "count must be 1-100" });
      if (!Number.isInteger(payload) || payload < 1000 || payload > 2_000_000) return void res.status(400).json({ message: "payload must be 1000-2000000" });
      const tasks: Task[] = [];
      for (let i = 0; i < count; i++) {
        const t = await deps.createTask(payload);
        await deps.publish(t.id);
        tasks.push(t);
      }
      tasksCreated.inc(count);
      res.status(201).json({ tasks });
    } catch (e) { next(e); }
  });

  api.get("/tasks", async (req, res, next) => {
    try {
      const limit = Math.min(Math.max(Number(req.query.limit ?? 50) || 50, 1), 200);
      res.json({ tasks: await deps.listTasks(limit) });
    } catch (e) { next(e); }
  });

  api.get("/tasks/:id", async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id < 1) return void res.status(400).json({ message: "invalid id" });
      const t = await deps.getTask(id);
      if (!t) return void res.status(404).json({ message: "not found" });
      res.json(t);
    } catch (e) { next(e); }
  });

  app.use("/api", api);

  app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
    log.error({ err: err.message }, "unhandled error");
    res.status(500).json({ message: "internal error" });
  });
  return app;
};
