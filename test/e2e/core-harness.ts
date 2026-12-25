import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export const AGENT_KEY = "claix-sdk-e2e-agent-key";
export const ADMIN_KEY = "claix-sdk-e2e-admin-key";
export const AGENT = "acme-portal";

const SEED_SQL = `
PRAGMA journal_mode = WAL;
CREATE TABLE orders (
  id INTEGER PRIMARY KEY,
  tenant_id INTEGER NOT NULL,
  status TEXT NOT NULL,
  amount NUMERIC NOT NULL,
  notes TEXT,
  customer_email TEXT NOT NULL,
  external_ref TEXT,
  api_secret TEXT
);
INSERT INTO orders (id, tenant_id, status, amount, notes, customer_email, external_ref, api_secret) VALUES
  (101, 10, 'pending', 45.00, NULL, 'buyer.acme@example.com', 'ext-101', 'secret-101'),
  (102, 10, 'pending', 80.00, 'gift wrap', 'ops.acme@example.com', 'ext-102', 'secret-102'),
  (103, 10, 'paid', 650.00, 'invoiced', 'finance.acme@example.com', 'ext-103', 'secret-103'),
  (104, 10, 'pending', 30.00, NULL, 'store.acme@example.com', 'ext-104', 'secret-104'),
  (105, 10, 'pending', 55.00, 'rush', 'warehouse.acme@example.com', 'ext-105', 'secret-105'),
  (106, 10, 'pending', 40.00, NULL, 'alice@acme.com', 'ext-106', 'secret-106'),
  (107, 10, 'pending', 41.00, NULL, 'bob@acme.com', 'ext-107', 'secret-107'),
  (108, 10, 'pending', 42.00, NULL, 'preview@acme.com', 'ext-108', 'secret-108'),
  (201, 20, 'pending', 120.00, NULL, 'buyer.globex@example.com', 'ext-201', 'secret-201'),
  (202, 20, 'paid', 900.00, 'invoiced', 'finance.globex@example.com', 'ext-202', 'secret-202');
CREATE TABLE refunds (
  id INTEGER PRIMARY KEY,
  order_id INTEGER NOT NULL,
  tenant_id INTEGER NOT NULL
);
CREATE TABLE aged_orders (
  id INTEGER PRIMARY KEY,
  tenant_id INTEGER NOT NULL,
  status TEXT NOT NULL
);
INSERT INTO aged_orders (id, tenant_id, status) VALUES (1, 10, 'pending');
`;

export type CoreHarness = {
  dir: string;
  dbPath: string;
  port: number;
  baseUrl: string;
  child: ChildProcess;
};

function write(file: string, contents: string) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, contents.endsWith("\n") ? contents : `${contents}\n`);
}

export function resolveCoreDir(): string {
  const fromEnv = process.env.CLAIX_CORE_DIR?.trim();
  const candidates = [
    fromEnv,
    path.resolve(process.cwd(), "..", "..", "claix-core"),
    path.resolve(process.cwd(), "..", "claix-core"),
    "C:\\Users\\Gael\\claix-core",
  ].filter((value): value is string => Boolean(value));
  for (const candidate of candidates) {
    if (existsSync(path.join(candidate, "src", "cli.ts"))) return candidate;
  }
  throw new Error("claix-core was not found. Set CLAIX_CORE_DIR to the local checkout.");
}

async function freePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const server = createServer();
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
    server.on("error", reject);
  });
}

function writeWorkspace(dir: string, dbPath: string) {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(SEED_SQL);
  } finally {
    db.close();
  }
  write(path.join(dir, "claix", "routes", "orders.yaml"), `kind: open
description: Orders for one tenant. Safe columns only.
tables:
  - name: orders
    columns: [id, tenant_id, status, amount, notes]
`);
  write(path.join(dir, "claix", "routes", "order-status.yaml"), `kind: fixed
description: One order by id, scoped to the caller tenant.
tables:
  - name: orders
    columns: [id, tenant_id, status, amount, notes]
fixed_sql: select id, tenant_id, status, amount, notes from main.orders where id = :order_id
fixed_variables:
  - name: order_id
`);
  write(path.join(dir, "claix", "routes", "order-contact.yaml"), `kind: fixed
description: One order contact, with customer_email exposed only through the email mask.
tables:
  - name: orders
    columns: [id, tenant_id, status, customer_email]
    masks:
      customer_email: email
fixed_sql: select id, tenant_id, status, customer_email from main.orders where id = :order_id
fixed_variables:
  - name: order_id
`);
  write(path.join(dir, "claix", "agents", "acme-portal.yaml"), `display_name: Acme portal
routes: [orders, order-status, order-contact]
response_mode: raw
scope_mode: dynamic
scope:
  rules:
    - tables: [orders, aged_orders]
      any_of:
        - tenant_id: $tenant_id
`);
  write(path.join(dir, "claix", "tenant.yaml"), `scope:
  rules:
    - tables: [orders, aged_orders]
      any_of:
        - tenant_id: $tenant_id
`);
  write(path.join(dir, "claix", "guards", "orders-update.yaml"), `description: Bounded updates on pending orders.
operation: update
execute_on_allow: true
rollback:
  enabled: true
  invariants:
    - name: no_refund_issued
      sql: SELECT 1 FROM refunds WHERE order_id = :pk
      expect: empty
plan_guard:
  block_full_table_scan: true
  full_scan_min_rows: 1
preview:
  enabled: true
  redact_columns: [api_secret]
rules:
  - id: pending-one-row
    title: Update one pending order without touching protected columns
    applies_to: orders
    effect: allow
    on_unknown: deny
    allow_when:
      op: and
      args:
        - { op: eq, left: { op: col, row: old, column: status }, right: { op: lit, type: text, value: pending } }
        - { op: lte, left: { op: row_count }, right: { op: lit, type: number, value: "1" } }
        - { op: not, arg: { op: changed, column: amount } }
        - { op: not, arg: { op: changed, column: tenant_id } }
    needs_approval_when:
      op: eq
      left: { op: col, row: new, column: notes }
      right: { op: lit, type: text, value: needs_human }
    needs_approval_message: A person must approve this notes change.
    deny_message: Only a single pending order may be updated, and amount and tenant_id cannot change.
`);
  write(path.join(dir, "claix", "guards", "orders-insert.yaml"), `description: Check-only inserts of pending orders.
operation: insert
execute_on_allow: false
rollback: false
rules:
  - id: pending-insert
    title: Insert one pending order for the caller tenant
    applies_to: orders
    effect: allow
    on_unknown: deny
    allow_when:
      op: and
      args:
        - { op: eq, left: { op: col, row: new, column: status }, right: { op: lit, type: text, value: pending } }
        - { op: lte, left: { op: row_count }, right: { op: lit, type: number, value: "1" } }
    deny_message: Only a single pending insert is allowed.
`);
  write(path.join(dir, "claix", "guards", "aged-orders-update.yaml"), `description: One-second rollback window on aged_orders.
operation: update
execute_on_allow: true
rollback:
  enabled: true
  max_age: 1s
rules:
  - id: aged-one-row
    title: Update one pending aged order
    applies_to: aged_orders
    effect: allow
    on_unknown: deny
    allow_when:
      op: and
      args:
        - { op: eq, left: { op: col, row: old, column: status }, right: { op: lit, type: text, value: pending } }
        - { op: lte, left: { op: row_count }, right: { op: lit, type: number, value: "1" } }
    deny_message: Only a single pending aged order may be updated.
`);
  write(path.join(dir, "claix", "rollback.yaml"), `rollback:
  enabled: true
  dir: .claix/rollbacks
  max_rows: 500
  retention_days: 7
  max_storage_mb: 100
  allow_apply: true
`);
}

async function waitForHealth(baseUrl: string, child: ChildProcess): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < 30_000) {
    if (child.exitCode != null) {
      throw new Error(`claix-core exited before becoming healthy (code ${child.exitCode}).`);
    }
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return;
    } catch {
      // Server is still booting.
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error("claix-core did not become healthy in 30s.");
}

export async function startCore(): Promise<CoreHarness> {
  const coreDir = resolveCoreDir();
  const dir = mkdtempSync(path.join(tmpdir(), `claix-sdk-e2e-${randomBytes(4).toString("hex")}-`));
  mkdirSync(path.join(dir, "data"), { recursive: true });
  const dbPath = path.join(dir, "app.sqlite");
  writeWorkspace(dir, dbPath);
  const port = await freePort();
  const distCli = path.join(coreDir, "dist", "cli.js");
  const tsxCli = path.join(coreDir, "node_modules", "tsx", "dist", "cli.mjs");
  const serveArgs = existsSync(distCli) ? [distCli, "serve"] : [tsxCli, "src/cli.ts", "serve"];
  const child = spawn(process.execPath, serveArgs, {
    cwd: coreDir,
    env: {
      ...process.env,
      CLAIX_API_KEY: AGENT_KEY,
      CLAIX_ADMIN_KEY: ADMIN_KEY,
      CLAIX_BIND: "127.0.0.1",
      CLAIX_PORT: String(port),
      CLAIX_DB_ENGINE: "sqlite",
      CLAIX_DB_PATH: dbPath,
      CLAIX_CONFIG_DIR: path.join(dir, "claix"),
      CLAIX_DATA_DIR: path.join(dir, "data"),
      CLAIX_LOG_LEVEL: "warn",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await waitForHealth(baseUrl, child);
  } catch (error) {
    await stopCore({ dir, dbPath, port, baseUrl, child });
    throw error;
  }
  return { dir, dbPath, port, baseUrl, child };
}

export async function stopCore(harness: CoreHarness): Promise<void> {
  const { child, dir } = harness;
  if (child.exitCode == null) {
    child.kill("SIGTERM");
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        if (child.exitCode == null) child.kill("SIGKILL");
        resolve();
      }, 5_000);
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
  await new Promise((resolve) => setTimeout(resolve, 200));
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    await new Promise((resolve) => setTimeout(resolve, 400));
    rmSync(dir, { recursive: true, force: true });
  }
}

export function readOrder(dbPath: string, id: number): Record<string, unknown> | undefined {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    return db.prepare("SELECT id, tenant_id, status, amount, notes, customer_email FROM orders WHERE id = ?").get(id) as Record<string, unknown> | undefined;
  } finally {
    db.close();
  }
}

export function writeOrderNotes(dbPath: string, id: number, notes: string): void {
  const db = new DatabaseSync(dbPath);
  try {
    db.prepare("UPDATE orders SET notes = ? WHERE id = ?").run(notes, id);
  } finally {
    db.close();
  }
}

/** Move the primary key so a later UPDATE ... WHERE id = ? matches a different row set. */
export function rekeyOrder(dbPath: string, fromId: number, toId: number): void {
  const db = new DatabaseSync(dbPath);
  try {
    db.prepare("UPDATE orders SET id = ? WHERE id = ?").run(toId, fromId);
  } finally {
    db.close();
  }
}

export function countCancelled(dbPath: string): number {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const row = db.prepare("SELECT COUNT(*) AS n FROM orders WHERE status = 'cancelled'").get() as { n: number };
    return Number(row.n);
  } finally {
    db.close();
  }
}

export function insertRefund(dbPath: string, orderId: number, tenantId = 10): void {
  const db = new DatabaseSync(dbPath);
  try {
    db.prepare("INSERT INTO refunds (id, order_id, tenant_id) VALUES (?, ?, ?)").run(orderId, orderId, tenantId);
  } finally {
    db.close();
  }
}

export function readAgedOrder(dbPath: string, id: number): Record<string, unknown> | undefined {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    return db.prepare("SELECT id, tenant_id, status FROM aged_orders WHERE id = ?").get(id) as Record<string, unknown> | undefined;
  } finally {
    db.close();
  }
}

export function countRollbacks(harnessDir: string): number {
  const indexPath = path.join(harnessDir, "data", ".claix", "rollbacks", "index.sqlite");
  if (!existsSync(indexPath)) return 0;
  const db = new DatabaseSync(indexPath, { readOnly: true });
  try {
    const row = db.prepare("SELECT COUNT(*) AS n FROM rollbacks").get() as { n: number };
    return Number(row.n);
  } finally {
    db.close();
  }
}
