import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { accounts } from "./accounts.mjs";
import { operations } from "./ops.mjs";
import { DatabaseSync } from "node:sqlite";
test("private management, membership, revocation and audit", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "lmp-ops-"));
  const path = join(dir, "test.db");
  let code;
  const account = accounts(path, {
    sendMail: async (_, v) => {
      code = v;
    },
  });
  account.server.listen(0, "127.0.0.1");
  await once(account.server, "listening");
  const server = operations(path, 0);
  await once(server, "listening");
  t.after(async () => {
    await Promise.all(
      [server, account.server].map((s) => new Promise((resolve) => s.close(resolve))),
    );
    account.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const origin = "http://127.0.0.1:" + server.address().port;
  const api = async (action, args = {}, status = 200, from = origin) => {
    const res = await fetch(origin + "/ops", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-LMP-Ops": "1", origin: from },
      body: JSON.stringify({ action, ...args }),
    });
    assert.equal(res.status, status);
    return res.json();
  };
  const app = "http://127.0.0.1:" + account.server.address().port + "/v1/";
  const send = async (url, data, token) =>
    fetch(app + url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
      body: JSON.stringify(data),
    });
  const email = "pilot@example.org";
  await send("email/send", { email });
  const {
    token,
    user: { id },
  } = await (await send("email/verify", { email, code, label: "test" })).json();
  const { id: device } = await (
    await send("bindings/bind", { kind: "desktop", label: "test", proof: "d".repeat(64) }, token)
  ).json();
  await api("overview", {}, 403, "https://example.org");
  const fixture = new DatabaseSync(path);
  const now = Date.now(),
    day = 86400000;
  fixture
    .prepare("INSERT INTO app_versions VALUES(?,?,?,?,?)")
    .run(id, "windows", "0.23.3", now - 1000, "");
  fixture
    .prepare("INSERT INTO app_versions VALUES(?,?,?,?,?)")
    .run("old-client", "android", "0.22.0", now - 31 * day, "");
  const health = await api("health");
  assert.equal(health.counts.reporting, 1);
  fixture.close();
  assert.equal(health.status, "ok");
  assert.deepEqual(health.database.integrity, ["ok"]);
  assert.equal(health.database.foreignKeyIssues, 0);
  assert.equal(health.counts.users, 1);
  assert.equal(JSON.stringify(health).includes(path), false);
  const list = await api("overview", { query: email });
  assert.equal(list.users[0].id, id);
  assert.equal(list.stats.devices, 1);
  assert.equal(list.stats.desktop, 1);
  assert.equal(list.stats.mobile, 0);
  assert.equal(list.stats.recent, 1);
  const detail = await api("detail", { id });
  assert.equal(detail.devices[0].kind, "desktop");
  assert.equal(detail.devices[0].sessionValid, 1);
  assert.equal(detail.versions[0].version, "0.23.3");
  assert.equal(detail.sessions.total, 1);
  assert.equal(detail.sessions.rows[0].kind, "desktop");
  assert(!JSON.stringify(detail).includes(token));
  assert(!JSON.stringify(list).includes(email));
  const prev = async () => (await api("detail", { id })).user;
  const previous = await prev();
  await api("plan", { id, previous, plan: "pro", days: -1 }, 400);
  await api("plan", { id, previous, plan: "pro", days: 30 });
  assert.equal((await api("overview")).stats.members, 1);
  await api("disable", { id, previous }, 409);
  await api("unbind", { id, previous: { ...(await prev()), device } });
  assert.equal((await api("overview")).stats.devices, 0);
  assert.equal(
    (await fetch(app + "me", { headers: { Authorization: "Bearer " + token } })).status,
    401,
  );
  await api("disable", { id, previous: await prev() });
  assert.equal((await prev()).disabled, 1);
  await api("enable", { id, previous: await prev() });
  assert.equal((await prev()).disabled, 0);
  assert.equal((await api("overview")).events.length, 4);
  const audit = await api("audit", {
    type: "plan",
    uid: id,
    from: now - 10000,
    to: Date.now() + 10000,
  });
  assert.equal(audit.rows.length, 1);
  assert(audit.rows[0].event.startsWith("ops plan "));
  assert.equal(audit.more, false);
  await api("audit", { type: "unknown" }, 400);
  await api("audit", { from: 100, to: 1 }, 400);
  const batch = await api("issue", { count: 3, days: 14, note: "合作方第一批" });
  assert.equal(batch.codes.length, 3);
  assert.equal(new Set(batch.codes.map((x) => x.code)).size, 3);
  assert(batch.expiresAt >= Date.now() + 13 * day);
  const invites = await api("invites", { state: "active" });
  assert.equal(invites.length, 3);
  assert.equal(invites[0].note, "合作方第一批");
  await api("cancelInvite", { id: batch.codes[0].id });
  assert.equal((await api("invites", { state: "revoked" })).length, 1);
  assert.equal((await api("invites", { state: "active" })).length, 2);
  await api("issue", { count: 101 }, 400);
  await api("issue", { days: 0 }, 400);
  await api("invites", { state: "unknown" }, 400);
  assert.equal((await api("audit", { type: "issue" })).rows.length, 3);
  const firstPage = await api("audit", { limit: 2 });
  assert.equal(firstPage.rows.length, 2);
  assert.equal(firstPage.more, true);
  assert.equal((await api("audit", { limit: 2, before: firstPage.next })).rows.length, 2);
  assert.equal((await api("backupStatus")).status, "not_configured");
  const statusPath = join(dir, "backup-status.json");
  writeFileSync(
    statusPath,
    JSON.stringify({
      status: "ok",
      restoreVerified: true,
      lastSuccessAt: Date.now(),
      retained: 14,
    }),
  );
  assert.equal((await api("backupStatus")).status, "ok");
  writeFileSync(
    statusPath,
    JSON.stringify({
      status: "ok",
      restoreVerified: true,
      lastSuccessAt: Date.now() - 37 * 3600000,
    }),
  );
  assert.equal((await api("backupStatus")).status, "error");
  writeFileSync(
    statusPath,
    JSON.stringify({ status: "error", restoreVerified: true, lastSuccessAt: Date.now() }),
  );
  assert.equal((await api("backupStatus")).status, "error");
});
