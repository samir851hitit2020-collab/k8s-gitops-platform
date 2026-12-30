// Pure job logic, kept separate from RabbitMQ/Postgres so it can be unit tested.
export const MAX_ATTEMPTS = 3;

export const countPrimes = (n: number): number => {
  const sieve = new Uint8Array(n + 1);
  let count = 0;
  for (let i = 2; i <= n; i++) {
    if (sieve[i]) continue;
    count++;
    for (let j = i * i; j <= n; j += i) sieve[j] = 1;
  }
  return count;
};

export type Outcome = "completed" | "retry" | "dead-letter" | "skipped";

export interface JobStore {
  // Marks the task PROCESSING and returns its payload and new attempt count, or null if already COMPLETED / missing.
  start(id: number): Promise<{ payload: number; attempts: number } | null>;
  complete(id: number, result: string): Promise<void>;
  fail(id: number, error: string, final: boolean): Promise<void>;
}

export const handleJob = async (
  id: number,
  store: JobStore,
  opts: { failRate: number; random?: () => number },
): Promise<Outcome> => {
  const job = await store.start(id);
  if (!job) return "skipped";
  try {
    if ((opts.random ?? Math.random)() < opts.failRate) throw new Error("simulated failure");
    const primes = countPrimes(job.payload);
    await store.complete(id, `${primes} primes <= ${job.payload}`);
    return "completed";
  } catch (e) {
    const final = job.attempts >= MAX_ATTEMPTS;
    await store.fail(id, (e as Error).message, final);
    return final ? "dead-letter" : "retry";
  }
};
