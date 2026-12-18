import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { accounts } from "./accounts.mjs";
import { operations } from "./ops.mjs";
test("beta access", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "lmp-ops-"));
  const path = join(dir, "test.db");
  let code,
    clock = Date.now();
  const account = accounts(path, {
    betaOnly: true,
    now: () => clock,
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

  const login = () => send("email/send", { email });
  assert.equal((await login()).status, 403);
  const redeem = (code, address = email) => send("beta/redeem", { email: address, code });
  const first = await api("issue");
  assert.equal((await redeem(first.code)).status, 200);
  assert.equal((await redeem(first.code, "other@example.org")).status, 400);
  await api("cancelInvite", { id: first.id });
  assert.equal((await login()).status, 403);
  const next = await api("issue");
  clock += 8 * 86400000;
  assert.equal((await redeem(next.code)).status, 400);
  clock = Date.now();
  assert.equal((await redeem(next.code, email.toUpperCase())).status, 200);
  assert.equal((await login()).status, 200);
  assert.equal((await send("email/verify", { email, code, label: "test" })).status, 200);
  assert.ok((await api("invites"))[0].used);
  await api("cancelInvite", { id: next.id }, 409);
  clock += 8 * 86400000;
  assert.equal((await login()).status, 200);
});
