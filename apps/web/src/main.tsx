import React, { useCallback, useEffect, useState } from "react";
import ReactDOM from "react-dom/client";
import "./styles.css";

type Task = { id: number; payload: number; status: string; attempts: number; result: string | null; created_at: string };

function App() {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [version, setVersion] = useState("?");
  const [error, setError] = useState("");

  const refresh = useCallback(async () => {
    try {
      const r = await fetch("/api/tasks?limit=30");
      if (!r.ok) throw new Error(`API returned ${r.status}`);
      setTasks((await r.json()).tasks);
      const v = await fetch("/api/version");
      if (v.ok) setVersion((await v.json()).version);
      setError("");
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 2000);
    return () => clearInterval(t);
  }, [refresh]);

  const enqueue = async (count: number, payload: number) => {
    const r = await fetch("/api/tasks", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ count, payload }) });
    if (!r.ok) setError(`Enqueue failed: ${r.status}`);
    refresh();
  };

  const counts = tasks.reduce<Record<string, number>>((a, t) => ({ ...a, [t.status]: (a[t.status] ?? 0) + 1 }), {});

  return (
    <main>
      <header>
        <h1>Task Platform</h1>
        <span className="version">api {version}</span>
      </header>
      <p>Each task counts the primes below a number. Tasks go through RabbitMQ to workers that KEDA scales on queue length.</p>
      <div className="actions">
        <button onClick={() => enqueue(1, 50000)}>Add 1 task</button>
        <button onClick={() => enqueue(50, 2000000)}>Add 50 heavy tasks (watch workers scale)</button>
      </div>
      <div className="summary">
        {Object.entries(counts).map(([s, n]) => <span key={s} className={`status ${s}`}>{s}: {n}</span>)}
      </div>
      {error && <p className="error">{error}</p>}
      <table>
        <thead><tr><th>ID</th><th>Status</th><th>Attempts</th><th>Result</th><th>Created</th></tr></thead>
        <tbody>
          {tasks.map((t) => (
            <tr key={t.id}>
              <td>{t.id}</td>
              <td><span className={`status ${t.status}`}>{t.status}</span></td>
              <td>{t.attempts}</td>
              <td>{t.result ?? "-"}</td>
              <td>{new Date(t.created_at).toLocaleTimeString()}</td>
            </tr>
          ))}
          {tasks.length === 0 && <tr><td colSpan={5}>No tasks yet.</td></tr>}
        </tbody>
      </table>
    </main>
  );
}

ReactDOM.createRoot(document.getElementById("root")!).render(<React.StrictMode><App /></React.StrictMode>);
