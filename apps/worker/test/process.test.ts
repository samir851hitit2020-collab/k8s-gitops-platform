import { describe, it, expect, vi } from "vitest";
import { countPrimes, handleJob, MAX_ATTEMPTS, type JobStore } from "../src/process.js";

const store = (attempts: number | null): JobStore & { [k: string]: any } => ({
  start: vi.fn(async () => (attempts === null ? null : { payload: 100, attempts })),
  complete: vi.fn(async () => {}),
  fail: vi.fn(async () => {}),
});

describe("worker", () => {
  it("counts primes", () => {
    expect(countPrimes(10)).toBe(4);
    expect(countPrimes(100)).toBe(25);
  });
  it("completes a job", async () => {
    const s = store(1);
    expect(await handleJob(1, s, { failRate: 0 })).toBe("completed");
    expect(s.complete).toHaveBeenCalledWith(1, "25 primes <= 100");
  });
  it("skips completed or missing jobs (idempotent redelivery)", async () => {
    const s = store(null);
    expect(await handleJob(1, s, { failRate: 0 })).toBe("skipped");
    expect(s.complete).not.toHaveBeenCalled();
  });
  it("retries before the attempt limit", async () => {
    const s = store(1);
    expect(await handleJob(1, s, { failRate: 1 })).toBe("retry");
    expect(s.fail).toHaveBeenCalledWith(1, "simulated failure", false);
  });
  it("dead-letters on the last attempt", async () => {
    const s = store(MAX_ATTEMPTS);
    expect(await handleJob(1, s, { failRate: 1 })).toBe("dead-letter");
    expect(s.fail).toHaveBeenCalledWith(1, "simulated failure", true);
  });
});
