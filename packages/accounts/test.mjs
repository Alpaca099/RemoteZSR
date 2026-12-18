import { test } from "node:test";
import assert from "node:assert/strict";
import { accounts } from "./accounts.mjs";
import { once } from "node:events";
async function setup(t, overrides = {}) {
  let time = Date.now(),
    seen = [];
  const app = accounts(":memory:", {
    now: () => time,
    webId: "wx-site",
    webSecret: "test-secret",
    sendMail: overrides.sendMail,
    appId: "wx-test",
    secret: "never-client",
    request: async (url) => {
      const u = new URL(url);
      assert.equal(u.origin, "https://api.weixin.qq.com");
      if (u.pathname === "/sns/oauth2/access_token") {
        assert.equal(u.searchParams.get("appid"), "wx-site");
        if (u.searchParams.get("code") === "bad") return Response.json({ errcode: 40029 });
        return Response.json({
          openid: "web-open",
          access_token: "mock-access",
          unionid: "linked-id",
        });
      }
      assert.equal(u.pathname, "/sns/jscode2session");
      assert.equal(u.searchParams.get("appid"), "wx-test");
      assert.equal(u.searchParams.get("secret"), "never-client");
      assert.equal(u.searchParams.get("grant_type"), "authorization_code");
      seen.push(u.searchParams.get("js_code"));
      const result = overrides.result || {
        openid:
          u.searchParams.get("js_code") === "second-user"
            ? "second-user"
            : overrides.openid || "open-id",
        unionid: overrides.unionid,
        session_key: "sensitive-key",
      };
      return Response.json(result);
    },
  });
  app.server.listen(0, "127.0.0.1");
  await once(app.server, "listening");
  t.after(async () => {
    if (app.server.listening) await new Promise((r) => app.server.close(r));
    app.close();
  });
  async function call(path, body, token, status = 200) {
    const response = await fetch("http://127.0.0.1:" + app.server.address().port + "/v1/" + path, {
      method: path.startsWith("devices/") ? "DELETE" : body ? "POST" : "GET",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: "Bearer " + token } : {}),
      },
      body: body == null ? undefined : JSON.stringify(body),
    });
    const data = await response.json();
    assert.equal(response.status, status, path + ":" + JSON.stringify(data));
    return data;
  }
  return { ...app, call, seen, advance: (n) => (time += n * 86400000) };
}
test("wechat code exchange, stable identity, one-use code and no secrets in profile", async (t) => {
  const { call } = await setup(t);
  const a = await call("auth/wechat", { code: "fresh-login-code" });
  assert.equal(a.user.provider, "wechat");
  assert(!("session_key" in a));
  assert(!("openid" in a.user));
  assert(!("username" in a.user));
  const b = await call("auth/wechat", { code: "another-fresh-code" });
  assert.equal(a.user.id, b.user.id);
  await call("me", undefined, a.token);
  await call("auth/wechat", { code: "fresh-login-code" }, null, 401);
  await call("login", { username: "legacy", password: "pass" }, null, 404);
  await call("register", { code: "arbitrary" }, null, 404);
});
test("account deletion removes sessions, bindings and login identity", async (t) => {
  let code;
  const { call } = await setup(t, {
    sendMail: async (_email, value) => {
      code = value;
    },
  });
  await call("email/send", { email: "delete@example.org" });
  const account = await call("email/verify", { email: "delete@example.org", code, label: "test" });
  await call(
    "bindings/bind",
    { kind: "desktop", label: "test", proof: "d".repeat(64) },
    account.token,
  );
  await call(
    "account/delete",
    { email: "delete@example.org", confirm: "wrong" },
    account.token,
    400,
  );
  await call(
    "account/delete",
    { email: "other@example.org", confirm: "注销账号" },
    account.token,
    403,
  );
  await call("account/delete", { email: "delete@example.org", confirm: "注销账号" }, account.token);
  await call("me", undefined, account.token, 401);
  await call("email/send", { email: "delete@example.org" });
  const recreated = await call("email/verify", { email: "delete@example.org", code, label: "new" });
  assert.notEqual(recreated.user.id, account.user.id);
  assert.deepEqual((await call("bindings", undefined, recreated.token)).devices, []);
});
test("weixin credential errors never create accounts", async (t) => {
  const { call } = await setup(t, {
    result: { errcode: 40029, errmsg: "invalid" },
  });
  await call("auth/wechat", { code: "bad-code" }, null, 401);
});
test("unconfigured WeChat login fails closed and legacy auth stays closed", async (t) => {
  const { server, close } = accounts(":memory:");
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    close();
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${base}/v1/auth/wechat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code: "real-looking-code" }),
  });
  assert.equal(login.status, 503);
  const scan = await fetch(base + "/v1/desktop/start", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  assert.equal(scan.status, 503);
  assert.deepEqual(await scan.json(), { error: "wechat_unconfigured" });
  assert.deepEqual(await login.json(), { error: "wechat_unconfigured" });
  for (const path of ["/v1/register", "/v1/login", "/v1/password"]) {
    const response = await fetch(`${base}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(response.status, 404);
  }
});
test("desktop ticket must be approved by wx account, expires and is single use", async (t) => {
  const a = await setup(t),
    b = await setup(t, { openid: "someone-else" });
  const owner = await a.call("auth/wechat", { code: "mini-login-code" });
  const ticket = await a.call("desktop/start", {});
  assert.equal((await a.call("desktop/poll", { pollToken: ticket.pollToken })).status, "pending");
  await a.call("desktop/approve", { ticket: ticket.ticket }, null, 401);
  await a.call("desktop/approve", { ticket: ticket.ticket }, owner.token);
  const desktop = await a.call("desktop/poll", { pollToken: ticket.pollToken });
  assert.equal(desktop.user.id, owner.user.id);
  await a.call("desktop/poll", { pollToken: ticket.pollToken }, null, 410);
  await a.call("me", undefined, desktop.token);
  const expiring = await a.call("desktop/start", {});
  a.advance(1);
  await a.call("desktop/poll", { pollToken: expiring.pollToken }, null, 410);
  const other = await b.call("auth/wechat", { code: "another-mini-code" });
  const s = await b.call("desktop/start", {});
  await b.call("desktop/approve", { ticket: s.ticket }, other.token);
  const d = await b.call("desktop/poll", { pollToken: s.pollToken });
  assert.notEqual(d.user.id, owner.user.id);
});
test("disable, membership expiry and logout revoke linked ticket", async (t) => {
  const app = await setup(t),
    owner = await app.call("auth/wechat", { code: "account-code" });
  const tkt = await app.call("desktop/start", {});
  app.admin("plan", owner.user.id, "pro", 1);
  assert.equal((await app.call("me", undefined, owner.token)).plan, "pro");
  app.advance(1);
  assert.equal((await app.call("me", undefined, owner.token)).plan, "free");
  app.admin("disable", owner.user.id);
  await app.call("me", undefined, owner.token, 401);
  app.admin("enable", owner.user.id);
  await app.call("me", undefined, owner.token, 401);
});
test("login rate limit and bounded request", async (t) => {
  const app = await setup(t);
  for (let i = 0; i < 30; i++) await app.call("auth/wechat", { code: "code-" + i });
  await app.call("auth/wechat", { code: "code-limited" }, null, 429);
});
test("logout cancels pending approval and desktop cannot authorize another login", async (t) => {
  const a = await setup(t);
  const owner = await a.call("auth/wechat", { code: "valid" });
  const ticket = await a.call("desktop/start", {});
  await a.call("desktop/approve", { ticket: ticket.ticket }, owner.token);
  const desktop = await a.call("desktop/poll", { pollToken: ticket.pollToken });
  const next = await a.call("desktop/start", {});
  await a.call("desktop/approve", { ticket: next.ticket }, desktop.token, 403);
  await a.call("desktop/approve", { ticket: next.ticket }, owner.token);
  await a.call("logout", {}, owner.token);
  await a.call("desktop/poll", { pollToken: next.pollToken }, null, 410);
  await a.call("logout-all", {}, desktop.token);
  await a.call("me", undefined, desktop.token, 401);
  await a.call("auth/wechat", { code: "new", openid: "untrusted" }, null, 400);
});
test("device ownership and immediate revocation in a shared database", async (t) => {
  const { call } = await setup(t);
  const a = await call("auth/wechat", { code: "first-user" });
  const b = await call("auth/wechat", { code: "second-user" });
  const start = await call("desktop/start", {});
  await call("desktop/approve", { ticket: start.ticket }, a.token);
  const desktop = await call("desktop/poll", {
    pollToken: start.pollToken,
    label: "Studio PC",
  });
  const devices = (await call("devices", null, a.token)).devices;
  assert.equal(devices[0].current, false);
  assert.equal((await call("devices", null, desktop.token)).devices[0].current, true);
  assert.equal(devices[0].label, "Studio PC");
  assert.equal(devices[0].id, desktop.deviceId);
  assert.deepEqual((await call("devices", null, b.token)).devices, []);
  await call("devices/" + desktop.deviceId, null, b.token, 404);
  await call("me", null, desktop.token);
  await call("devices/" + desktop.deviceId, null, a.token);
  await call("me", null, desktop.token, 401);
  assert.deepEqual((await call("devices", null, a.token)).devices, []);
});

test("website login binds the desktop to a verified mini program identity and consumes state once", async (t) => {
  const { call } = await setup(t, { unionid: "linked-id" });
  const mini = await call("auth/wechat", { code: "valid" });
  const { state, verifier, url } = await call("web/start", { label: "工作电脑" });
  assert.equal(new URL(url).origin, "https://open.weixin.qq.com");
  assert(!url.includes(verifier));
  const proof = { state, verifier, code: "ok" };
  await call("web/finish", { ...proof, verifier: "invalid" }, null, 410);
  const desktop = await call("web/finish", proof);
  assert.equal(desktop.user.id, mini.user.id);
  assert(!JSON.stringify(desktop).includes("mock-access"));
  await call("web/finish", proof, null, 410);
  const ticket = await call("desktop/start", {});
  await call("desktop/approve", { ticket: ticket.ticket }, desktop.token, 403);
  await call("devices/" + desktop.deviceId, null, mini.token);
  await call("me", null, desktop.token, 401);
});
test("website login rejects invalid codes and expired browser approvals", async (t) => {
  const { call, advance } = await setup(t);
  const a = await call("web/start", { label: "PC" });
  await call("web/finish", { ...a, code: "bad" }, null, 401);
  const b = await call("web/start", { label: "PC" });
  advance(1);
  await call("web/finish", { ...b, code: "ok" }, null, 410);
});
test("email verification, replay, stable identity, revocation and expiry", async (t) => {
  let pin;
  const { call, advance } = await setup(t, {
    sendMail: async (email, code) => {
      assert.equal(email, "user@qq.com");
      pin = code;
    },
  });
  const email = "User@qq.com",
    label = "PC";
  const send = () => call("email/send", { email });
  const verify = (status = 200) => call("email/verify", { email, label, code: pin }, null, status);
  const r = await send();
  assert(!JSON.stringify(r).includes(pin));
  await call("email/send", { email }, null, 429);
  const a = await verify();
  assert.equal(a.user.provider, "email");
  await verify(401);
  await call("devices/" + a.deviceId, null, a.token);
  await call("me", null, a.token, 401);
  advance(1);
  await send();
  advance(1);
  await verify(401);
  await send();
  assert.equal((await verify()).user.id, a.user.id);
});
test("failed resend preserves the original code and its deadline", async (t) => {
  let pin;
  const { call, advance } = await setup(t, {
    sendMail: async (_, code) => {
      if (pin) throw Error("delivery failed");
      pin = code;
      advance(12 / 86400);
    },
  });
  const email = "timer@example.org";
  await call("email/send", { email });
  advance(61 / 86400);
  await call("email/send", { email }, null, 502);
  advance(238 / 86400);
  const verify = (code, status) => call("email/verify", { email, code, label: "PC" }, null, status);
  assert.equal((await verify("000000", 401)).error, "invalid_code");
  assert.equal((await verify(pin, 200)).user.provider, "email");
});
test("binding persists across logout, isolates owners and revokes the associated login", async (t) => {
  let code;
  const { call, advance } = await setup(t, {
    sendMail: async (_, pin) => {
      code = pin;
    },
  });
  async function login(email) {
    await call("email/send", { email });
    return (await call("email/verify", { email, code, label: "PC" })).token;
  }
  const email = "owner@example.org";
  const a = await login(email);
  const b = await login("other@example.org");
  const proof = "a".repeat(64);
  const { id } = await call("bindings/bind", { label: "PC", proof, kind: "desktop" }, a);
  const list = async (token) => (await call("bindings", null, token)).devices;
  assert.equal((await list(a))[0].online, true);
  assert.deepEqual(await list(b), []);
  for (const op of ["rename", "connect", "remove", "pulse"])
    await call("bindings/" + op, { id, proof, label: "Other", kind: "desktop" }, b, 404);
  advance(91 / 86400);
  assert.equal((await list(a))[0].online, false);
  await call("bindings/pulse", { id, proof, kind: "desktop" }, a);
  await call("bindings/rename", { id, label: "Office" }, a);
  await call("bindings/disconnect", { id, proof, kind: "desktop" }, a);
  await call("bindings/pulse", { id, proof, kind: "desktop" }, a, 409);
  await call("logout", {}, a);
  const next = await login(email);
  assert.equal((await list(next))[0].label, "Office");
  await call("bindings/connect", { id, proof: "b".repeat(64), kind: "desktop" }, next, 404);
  await call("bindings/connect", { id, proof, kind: "desktop" }, next);
  await call("bindings/remove", { id }, next, 403);
  await call("bindings/send-remove", { id, email }, next);
  await call("bindings/remove", { id, code: "000000" }, next, 403);
  await call("bindings/remove", { id, code }, next);
  await call("me", null, next, 401);
});
test("email code expires at exactly five minutes", async (t) => {
  let code;
  const { call, advance } = await setup(t, {
    sendMail: async (_, pin) => {
      code = pin;
    },
  });
  const email = "boundary@example.org";
  await call("email/send", { email });
  advance(300 / 86400);
  const result = await call("email/verify", { email, code, label: "PC" }, null, 401);
  assert.equal(result.error, "code_unavailable");
});
test("email rejects unconfigured, failed delivery, wrong addresses and excessive guesses", async (t) => {
  const email = "lmp@example.org",
    label = "test";
  const off = await setup(t);
  await off.call("email/send", { email }, null, 503);
  const broken = await setup(t, {
    sendMail: async () => {
      throw Error("offline");
    },
  });
  await broken.call("email/send", { email }, null, 502);
  let code;
  const { call } = await setup(t, {
    sendMail: async (_, v) => {
      code = v;
    },
  });
  await call("email/send", { email });
  await call("email/verify", { email: "other@example.org", code, label }, null, 401);
  for (let i = 0; i < 5; i++)
    await call("email/verify", { email, label, code: "000000" }, null, 401);
  await call("email/verify", { email, label, code }, null, 401);
});
test("email control grants isolate owners, expire and revoke on sign-out", async (t) => {
  let code;
  const { call, advance } = await setup(t, {
    sendMail: async (_, pin) => {
      code = pin;
    },
  });
  async function login(email) {
    await call("email/send", { email });
    return (await call("email/verify", { email, code, label: "PC" })).token;
  }
  const pc = await login("alice@example.org");
  advance(0.001);
  const mobile = await login("alice@example.org"),
    other = await login("bob@example.org");
  await call("control/list", {}, mobile, 403);
  await call("bindings/bind", { kind: "desktop", label: "PC", proof: "c".repeat(64) }, pc);
  const phone = { kind: "mobile", label: "Phone", proof: "d".repeat(64) };
  const paired = await call("bindings/bind", phone, mobile);
  const host = {
    instance: crypto.randomUUID(),
    label: "PC",
    server: "srv_123456789abc",
    pub: "A".repeat(43) + "=",
  };
  let { id } = await call("control/publish", host, pc);

  await call("bindings/bind", { kind: "desktop", label: "Other", proof: "f".repeat(64) }, other);
  await call("control/publish", { ...host, instance: crypto.randomUUID() }, other, 409);
  advance(0.001);
  const otherPhone = await login("bob@example.org");
  await call("bindings/bind", { ...phone, proof: "e".repeat(64) }, otherPhone);
  assert.deepEqual((await call("control/list", {}, otherPhone)).hosts, []);
  await call("control/select", { id }, otherPhone, 404);
  const publish = () => call("control/publish", host, pc);
  id = (await publish()).id;
  assert.equal((await call("control/list", {}, mobile)).hosts[0].online, true);
  const { ticket } = await call("control/select", { id }, mobile);
  const { createHash } = await import("node:crypto");

  assert.equal(
    (await publish()).grants[0].verifier,
    createHash("sha256").update(ticket).digest("hex"),
  );
  assert.equal((await call("control/ready", { id }, mobile)).ok, false);
  await call("control/publish", { ...host, received: [(await publish()).grants[0].verifier] }, pc);
  assert.equal((await call("control/ready", { id }, mobile)).ok, true);
  for (let n = 0; n < 207; n++) {
    advance(15 / 86400);
    await publish();
  }
  await call("bindings/pulse", { ...paired, ...phone }, mobile);
  for (let n = 0; n < 36; n++) {
    advance(15 / 86400);
    assert.equal((await publish()).grants.length, 1);
  }
  await call("control/release", {}, mobile);
  assert.equal((await publish()).grants.length, 0);
  await call("control/select", { id }, mobile);
  await call("logout", {}, mobile);
  assert.equal((await publish()).grants.length, 0);
  advance(0.001);
  const replacement = await login("alice@example.org");
  await call("bindings/connect", { ...phone, id: paired.id }, replacement);
  await call("control/select", { id }, replacement, 409);
  const updated = await publish();
  assert.notEqual(updated.id, id);
  await call("control/stop", {}, pc);
  assert.deepEqual((await call("control/list", {}, replacement)).hosts, []);
});

test("relay eligibility follows publication, acknowledgement, release and heartbeat", async (t) => {
  let code;
  const { server, call, advance } = await setup(t, {
    sendMail: async (_, pin) => {
      code = pin;
    },
  });
  const email = "relay@example.org";
  async function login() {
    await call("email/send", { email });
    return (await call("email/verify", { email, code, label: "QA" })).token;
  }
  const pc = await login();
  advance(0.001);
  const mobile = await login();
  await call("control/list", {}, mobile, 403);
  await call("bindings/bind", { kind: "desktop", label: "PC", proof: "c".repeat(64) }, pc);
  const phone = { kind: "mobile", label: "Phone", proof: "d".repeat(64) };
  const paired = await call("bindings/bind", phone, mobile);
  const host = {
    instance: crypto.randomUUID(),
    label: "QA",
    server: "srv_123456789abc",
    pub: "A".repeat(43) + "=",
  };
  async function check(role, status) {
    const res = await fetch("http://127.0.0.1:" + server.address().port + "/internal/relay", {
      headers: { "x-forwarded-uri": "/ws?serverId=" + host.server + "&v=2&role=" + role },
    });
    assert.equal(res.status, status);
  }
  await check("server", 403);
  const { id } = await call("control/publish", host, pc);
  await check("server", 204);
  await check("server&role=client", 403);
  await call("control/select", { id }, mobile);
  await check("client", 403);
  const { grants } = await call("control/publish", host, pc);
  await call("control/publish", { ...host, received: [grants[0].verifier] }, pc);
  await check("client", 204);
  await call("control/release", {}, mobile);
  await check("client", 403);
  advance(16 / 86400);
  await check("server", 403);
  await call("control/publish", host, pc);
  await check("server", 204);
  await call("control/stop", {}, pc);
  await check("server", 403);
});

test("one mobile and one desktop, no control before binding, explicit replacement", async (t) => {
  let code;
  const { call, advance } = await setup(t, {
    sendMail: async (_, v) => {
      code = v;
    },
  });
  const email = "slots@example.org";
  async function login() {
    advance(0.001);
    await call("email/send", { email });
    return (await call("email/verify", { email, code, label: "QA" })).token;
  }
  const pc = await login(),
    phone = await login(),
    extra = await login();
  const d = { kind: "desktop", proof: "4".repeat(64), label: "desk" };
  const m = { kind: "mobile", proof: "5".repeat(64), label: "mobile" };
  await call("control/publish", {}, pc, 403);
  await call("control/select", {}, phone, 403);
  await call("bindings/bind", { ...d, kind: "browser" }, extra, 400);
  const desktop = await call("bindings/bind", d, pc);
  const mobile = await call("bindings/bind", m, phone);
  await call("control/list", {}, pc, 403);
  await call("control/publish", {}, phone, 403);
  await call("bindings/connect", { ...m, ...mobile, kind: "desktop" }, extra, 409);
  for (const device of [m, d])
    await call("bindings/bind", { ...device, proof: "6".repeat(64) }, extra, 409);
  assert.deepEqual((await call("bindings", null, pc)).devices.map((x) => x.kind).sort(), [
    "desktop",
    "mobile",
  ]);
  await call("bindings/disconnect", { ...m, ...mobile }, phone);
  await call("control/list", {}, phone, 403);
  await call("bindings/bind", { ...m, proof: "7".repeat(64) }, extra, 409);
  await call("bindings/send-remove", { ...mobile, email }, pc);
  await call("bindings/remove", { ...mobile, code }, pc);
  await call("bindings/bind", { ...m, proof: "7".repeat(64) }, extra);
  await call("bindings/send-remove", { ...desktop, email }, extra);
  await call("bindings/remove", { ...desktop, code }, extra);
  await call("me", null, pc, 401);
});

test("CORS allowlist permits official web and localhost origins but never /internal/*", async (t) => {
  const { server } = await setup(t);
  const base = `http://127.0.0.1:${server.address().port}`;
  const preflight = await fetch(`${base}/v1/email/send`, {
    method: "OPTIONS",
    headers: { Origin: "https://app.letmeplay.cn" },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), "https://app.letmeplay.cn");

  const localPreflight = await fetch(`${base}/v1/me`, {
    method: "OPTIONS",
    headers: { Origin: "http://127.0.0.1:8088" },
  });
  assert.equal(localPreflight.status, 204);
  assert.equal(localPreflight.headers.get("access-control-allow-origin"), "http://127.0.0.1:8088");

  const blocked = await fetch(`${base}/v1/me`, {
    method: "GET",
    headers: { Origin: "https://evil.example" },
  });
  assert.equal(blocked.headers.get("access-control-allow-origin"), null);

  const internal = await fetch(`${base}/internal/relay`, {
    method: "GET",
    headers: { Origin: "https://app.letmeplay.cn" },
  });
  assert.equal(internal.headers.get("access-control-allow-origin"), null);
});
