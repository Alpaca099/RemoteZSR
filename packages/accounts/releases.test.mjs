import { createHash } from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { accounts } from "./accounts.mjs";
import { operations } from "./ops.mjs";
test("release controls", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "lmp-ops-"));
  const path = join(dir, "test.db");
  let code,
    clock = Date.now();
  const account = accounts(path, {
    betaOnly: false,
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

  await send("email/send", { email });
  const { token } = await (await send("email/verify", { email, code, label: "test" })).json();
  const body = Buffer.alloc(1100000);
  body.write("MZ");
  const sha = (b) => createHash("sha256").update(b).digest("hex");
  const headers = {
    origin,
    "X-LMP-Ops": "1",
    "Content-Type": "application/octet-stream",
    "X-Platform": "windows",
    "X-Version": "0.23.0",
    "X-Sha256": sha(body),
  };
  const upload = (h) => fetch(origin + "/upload", { method: "POST", headers: h, body });
  assert.equal((await upload({ ...headers, origin: "https://other.test" })).status, 403);
  assert.equal((await upload({ ...headers, "X-Sha256": "bad" })).status, 400);
  assert.equal((await upload(headers)).status, 503);
  writeFileSync(
    join(dir, "trusted-releases.json"),
    JSON.stringify({ "LMP-Setup-0.23.0-x64.exe": sha(body) }),
  );
  assert.equal((await upload({ ...headers, "X-Version": "0.23.2" })).status, 400);
  const { id } = await (await upload(headers)).json();
  assert.ok(id);
  const base = app.replace("/v1/", "/updates/windows/");
  const check = () => fetch(base + "latest.yml?x=1");
  assert.equal((await check()).status, 404);
  const args = { id, rollout: 100, notes: "LMP 23" };
  await api("publishRelease", { ...args, email });
  assert.equal((await check()).status, 404);
  const audience = { "X-Lmp-Audience": sha("lmp-release:" + email) };
  const target = await (await fetch(base + "latest.yml", { headers: audience })).json();
  assert.equal(target.sha256, sha(body));
  await api("publishRelease", { ...args, rollout: 5, mandatory: true }, 400);
  await api("publishRelease", { ...args, mandatory: true });
  const info = await (await check()).json();
  assert.equal(info.required, true);
  assert.equal(info.sha512, createHash("sha512").update(body).digest("base64"));
  const download = await fetch(base + info.path, { headers: { Range: "bytes=0-1" } });
  assert.equal(download.status, 206);
  assert.equal(await download.text(), "MZ");
  const hit = (version) =>
    fetch(app + "control/publish", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + token,
        "x-lmp-platform": "windows",
        "x-lmp-version": version,
      },
      body: "{}",
    });
  assert.equal((await hit("0.22.9")).status, 426);
  assert.notEqual((await hit("0.23.0")).status, 426);
  assert.equal((await api("releases")).stats[0].changed, 1);
  await hit("0.22.9");
  await api("publishRelease", args);
  await hit("0.23.0");
  const report = (await api("releases")).rows[0];
  assert.equal(report.upgraded, 1);
  assert.equal(report.expected, 1);
  await api("withdrawRelease", { id });
  assert.equal((await check()).status, 404);
  assert.equal((await fetch(base + info.path)).status, 404);
});
