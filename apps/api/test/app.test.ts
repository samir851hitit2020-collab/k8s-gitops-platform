import { describe, it, expect, vi } from "vitest";
import request from "supertest";
import { createApp, type Deps, type Task } from "../src/app.js";

const task = (id: number): Task => ({ id, payload: 1000, status: "QUEUED", attempts: 0, result: null, created_at: "", updated_at: "" });
const deps = (over: Partial<Deps> = {}): Deps => ({
  faultRate: 0,
  createTask: vi.fn(async () => task(1)),
  listTasks: vi.fn(async () => [task(2), task(1)]),
  getTask: vi.fn(async (id: number) => (id === 1 ? task(1) : null)),
  publish: vi.fn(async () => {}),
  ready: vi.fn(async () => true),
  ...over,
});

describe("api", () => {
  it("health and readiness", async () => {
    const app = createApp(deps());
    expect((await request(app).get("/healthz")).status).toBe(200);
    expect((await request(app).get("/readyz")).status).toBe(200);
    expect((await request(createApp(deps({ ready: async () => false }))).get("/readyz")).status).toBe(503);
  });

  it("creates and publishes tasks", async () => {
    const d = deps();
    const r = await request(createApp(d)).post("/api/tasks").send({ count: 3, payload: 5000 });
    expect(r.status).toBe(201);
    expect(r.body.tasks).toHaveLength(3);
    expect(d.createTask).toHaveBeenCalledWith(5000);
    expect(d.publish).toHaveBeenCalledTimes(3);
  });

  it("validates input", async () => {
    const app = createApp(deps());
    expect((await request(app).post("/api/tasks").send({ count: 500 })).status).toBe(400);
    expect((await request(app).post("/api/tasks").send({ payload: 1 })).status).toBe(400);
    expect((await request(app).get("/api/tasks/abc")).status).toBe(400);
    expect((await request(app).get("/api/tasks/9")).status).toBe(404);
  });

  it("returns 500 when the queue is down", async () => {
    const r = await request(createApp(deps({ publish: async () => { throw new Error("queue unavailable"); } }))).post("/api/tasks").send({});
    expect(r.status).toBe(500);
  });

  it("injects faults when FAULT_RATE is 1", async () => {
    const app = createApp(deps({ faultRate: 1 }));
    expect((await request(app).get("/api/tasks")).status).toBe(500);
    expect((await request(app).get("/healthz")).status).toBe(200); // probes unaffected
  });

  it("exposes Prometheus metrics with route labels", async () => {
    const app = createApp(deps());
    await request(app).get("/api/tasks");
    const m = await request(app).get("/metrics");
    expect(m.text).toContain('http_requests_total{method="GET",route="/api/tasks",status="200"}');
    expect(m.text).toContain("http_request_duration_seconds_bucket");
  });
});
