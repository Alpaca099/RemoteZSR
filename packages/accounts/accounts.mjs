import { releases } from "./releases.mjs";
import { randomInt, createHmac, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
const assets = new Map(
  ["index.html", "ui.js", "qr.js"].map((f) => [
    f === "index.html" ? "/account" : "/account/" + f,
    readFileSync(new URL(f, import.meta.url)),
  ]),
);
import { DatabaseSync } from "node:sqlite";
import { randomBytes, randomUUID, createHash } from "node:crypto";
import { createServer } from "node:http";
const random = () => randomBytes(32).toString("base64url"),
  digest = (x) => createHash("sha256").update(x).digest("hex");
const day = 86400000;
function fail(status, error) {
  throw Object.assign(new Error(error), { status });
}
function days(n) {
  if (!Number.isInteger(n) || n < 1 || n > 3650) fail(400, "invalid_days");
  return n * day;
}
export function accounts(
  path,
  {
    betaOnly = process.env.LMP_BETA_ONLY === "1",
    now = Date.now,
    appId,
    secret,
    sendMail,
    webId,
    webSecret,
    request = globalThis.fetch,
  } = {},
) {
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;
 CREATE TABLE IF NOT EXISTS invites(id TEXT PRIMARY KEY, hash TEXT UNIQUE NOT NULL, tail TEXT NOT NULL, created INTEGER, expires INTEGER, email TEXT, used TEXT, revoked INTEGER);
 CREATE INDEX IF NOT EXISTS invite_email ON invites(email);
 CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,name TEXT UNIQUE NOT NULL,salt TEXT NOT NULL,hash TEXT NOT NULL,created INTEGER NOT NULL,disabled INTEGER DEFAULT 0,plan TEXT DEFAULT 'free',expires INTEGER DEFAULT 0);

 CREATE TABLE IF NOT EXISTS wx_identity(subject TEXT PRIMARY KEY,uid TEXT UNIQUE NOT NULL REFERENCES users(id));
 CREATE TABLE IF NOT EXISTS wx_links(subject TEXT PRIMARY KEY,uid TEXT NOT NULL REFERENCES users(id));
 CREATE TABLE IF NOT EXISTS wx_sessions(key TEXT PRIMARY KEY,uid TEXT NOT NULL REFERENCES users(id),expires INTEGER NOT NULL,kind TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS wx_uid ON wx_sessions(uid);
 CREATE INDEX IF NOT EXISTS wx_exp ON wx_sessions(expires);
 CREATE TABLE IF NOT EXISTS wx_codes(key TEXT PRIMARY KEY,expires INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS wx_scan(ticket TEXT PRIMARY KEY,poll TEXT UNIQUE NOT NULL,expires INTEGER NOT NULL,approved TEXT REFERENCES wx_sessions(key) ON DELETE CASCADE);
 CREATE TABLE IF NOT EXISTS desktop_devices(id TEXT PRIMARY KEY,session_key TEXT UNIQUE NOT NULL REFERENCES wx_sessions(key) ON DELETE CASCADE,label TEXT NOT NULL,created INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS account_hosts(
   id TEXT PRIMARY KEY, owner TEXT UNIQUE NOT NULL REFERENCES wx_sessions(key) ON DELETE CASCADE,
   instance TEXT NOT NULL, label TEXT NOT NULL, server TEXT NOT NULL, pub TEXT NOT NULL, seen INTEGER NOT NULL);
 CREATE INDEX IF NOT EXISTS account_host_server ON account_hosts(server,seen);
 CREATE TABLE IF NOT EXISTS control_grants(
   client TEXT PRIMARY KEY REFERENCES wx_sessions(key) ON DELETE CASCADE,
   host TEXT NOT NULL REFERENCES account_hosts(id) ON DELETE CASCADE,
   verifier TEXT UNIQUE NOT NULL, expires INTEGER NOT NULL,ready INTEGER NOT NULL DEFAULT 0);
 CREATE TABLE IF NOT EXISTS bound_devices(
   id TEXT PRIMARY KEY,uid TEXT NOT NULL REFERENCES users(id),proof TEXT NOT NULL UNIQUE,
   label TEXT NOT NULL,seen INTEGER NOT NULL,
   active TEXT UNIQUE REFERENCES wx_sessions(key) ON DELETE SET NULL);
 CREATE INDEX IF NOT EXISTS bound_owner ON bound_devices(uid);
  CREATE TABLE IF NOT EXISTS audit(at INTEGER,uid TEXT,event TEXT);`);
  const run = (sql, ...args) => db.prepare(sql).run(...args),
    get = (sql, ...args) => db.prepare(sql).get(...args);
  // Legacy bindings have no trustworthy platform. Keep their proof, but
  // require an explicit reconnect before assigning either slot.
  if (
    !db
      .prepare("PRAGMA table_info(bound_devices)")
      .all()
      .some((c) => c.name === "kind")
  ) {
    tx(() => {
      db.exec("ALTER TABLE bound_devices ADD COLUMN kind TEXT CHECK(kind IN ('mobile','desktop'))");
      db.exec("UPDATE bound_devices SET active=NULL; DELETE FROM account_hosts;");
    });
  }
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS one_bound_kind ON bound_devices(uid,kind)");
  const release = releases(db, path);
  function tx(fn) {
    db.exec("BEGIN IMMEDIATE");
    try {
      let result = fn();
      db.exec("COMMIT");
      return result;
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }
  const audit = (uid, event) => run("INSERT INTO audit VALUES(?,?,?)", now(), uid, event);
  const profile = (u) => ({
    id: u.id,
    provider: u.name?.startsWith("mail:") ? "email" : "wechat",
    createdAt: u.created,
    plan: u.expires > now() ? u.plan : "free",
    planExpiresAt: u.expires || null,
    disabled: !!u.disabled,
  });
  function admin(action, id, plan, n) {
    return tx(() => {
      const u = get("SELECT * FROM users WHERE id=?", id);
      if (!u) fail(404, "not_found");
      if (action === "show") return profile(u);
      if (action === "plan") {
        if (!["free", "pro", "business"].includes(plan)) fail(400, "invalid_plan");
        const until = plan === "free" ? 0 : now() + days(n);
        run("UPDATE users SET plan=?,expires=? WHERE id=?", plan, until, u.id);
        audit(u.id, "plan " + plan + " " + until);
      } else if (["disable", "enable", "revoke"].includes(action)) {
        if (action !== "revoke")
          run("UPDATE users SET disabled=? WHERE id=?", Number(action === "disable"), u.id);
        run("DELETE FROM wx_sessions WHERE uid=?", u.id);
        audit(u.id, action);
      } else fail(400, "invalid_action");
      return profile(get("SELECT * FROM users WHERE id=?", u.id));
    });
  }
  const buckets = new Map();
  function limit(key, max) {
    const t = now();
    if (buckets.size >= 10000) {
      for (const [k, b] of buckets) if (b.end <= t) buckets.delete(k);
      if (buckets.size >= 10000) fail(429, "busy");
    }
    let b = buckets.get(key);
    if (!b || b.end <= t) {
      b = { end: t + 60000, n: 0 };
      buckets.set(key, b);
    }
    if (++b.n > max) fail(429, "rate_limited");
  }
  function session(key) {
    const u = get(
      "SELECT u.*,s.kind FROM wx_sessions s JOIN users u ON s.uid=u.id WHERE s.key=? AND s.expires>? AND u.disabled=0",
      key,
      now(),
    );
    if (!u) fail(401, "unauthorized");
    return u;
  }
  function issue(u, kind, label) {
    const token = random(),
      expiresAt = now() + 7 * day;
    run("DELETE FROM wx_sessions WHERE expires<=?", now());
    run(
      "DELETE FROM wx_sessions WHERE uid=? AND rowid NOT IN (SELECT rowid FROM wx_sessions WHERE uid=? ORDER BY rowid DESC LIMIT 4)",
      u.id,
      u.id,
    );
    run("INSERT INTO wx_sessions VALUES(?,?,?,?)", digest(token), u.id, expiresAt, kind);
    let deviceId;
    if (kind === "desktop") {
      deviceId = randomUUID();
      run("INSERT INTO desktop_devices VALUES(?,?,?,?)", deviceId, digest(token), label, now());
      audit(u.id, "desktop_login " + deviceId);
    }
    return { token, expiresAt, user: profile(u), deviceId };
  }
  const mailChallenges = new Map();
  const mailKey = randomBytes(32);
  function proof(key, code) {
    return createHmac("sha256", mailKey)
      .update(key + ":" + code)
      .digest();
  }
  const proofForRemoval = (purpose, code) => proof(purpose, code);
  function normalizedEmail(data) {
    if (typeof data.email !== "string") fail(400, "invalid_email");
    const email = data.email.trim().toLowerCase();
    if (
      email.length > 254 ||
      !/^[a-z0-9_+%-]+(?:\.[a-z0-9_+%-]+)*@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(email) ||
      email.split("@")[0].length > 64
    )
      fail(400, "invalid_email");
    return email;
  }
  function redeem(data, ip) {
    limit("beta:" + ip, 15);
    const email = digest(normalizedEmail(data));
    const code = typeof data.code === "string" ? data.code.trim().toUpperCase() : "";
    if (!/^LMP-[A-F0-9]{32}$/.test(code)) fail(400, "invalid_invite");
    return tx(() => {
      const row = get("SELECT * FROM invites WHERE hash=?", digest(code));
      if (
        !row ||
        row.revoked ||
        row.expires <= now() ||
        row.used ||
        (row.email && row.email !== email)
      )
        fail(400, "invalid_invite");
      if (
        get("SELECT id FROM users WHERE name=?", "mail:" + email) ||
        get(
          "SELECT id FROM invites WHERE email=? AND revoked IS NULL AND expires>? AND id<>?",
          email,
          now(),
          row.id,
        )
      )
        fail(409, "already_enrolled");
      run("UPDATE invites SET email=? WHERE id=?", email, row.id);
      return { ok: true, expires: row.expires };
    });
  }
  function invitation(key) {
    const row = get(
      "SELECT id FROM invites WHERE email=? AND revoked IS NULL AND used IS NULL AND expires>?",
      key,
      now(),
    );
    if (!row) fail(403, "invite_required");
    return row.id;
  }
  async function emailLogin(data, send, ip, purpose = "") {
    const email = normalizedEmail(data);
    if (!sendMail) fail(503, "mail_unconfigured");
    const key = purpose || digest(email);
    const time = now();
    for (const [id, c] of mailChallenges)
      if (!c.sending && c.expiry <= time && c.retry <= time) mailChallenges.delete(id);
    const entry = mailChallenges.get(key);
    if (send) {
      limit("send:" + ip, 50);
      if (betaOnly && !purpose && !get("SELECT id FROM users WHERE name=?", "mail:" + key))
        invitation(key);
      if (entry && (entry.sending || time < entry.retry)) fail(429, "rate_limited");
      if (mailChallenges.size >= 1000) fail(429, "busy");
      const bucket = String(Math.floor(time / day));
      run("CREATE TABLE IF NOT EXISTS mail_usage(day TEXT PRIMARY KEY,count INTEGER NOT NULL)");
      run("DELETE FROM mail_usage WHERE day < ?", String(Number(bucket) - 2));
      const used = run(
        "INSERT INTO mail_usage VALUES(?,1) ON CONFLICT(day) DO UPDATE SET count=count+1 WHERE count<95",
        bucket,
      );
      if (!used.changes) fail(429, "quota");
      run(
        "CREATE TABLE IF NOT EXISTS mail_email_usage(day TEXT,email TEXT,count INTEGER NOT NULL,PRIMARY KEY(day,email))",
      );
      run("DELETE FROM mail_email_usage WHERE day < ?", String(Number(bucket) - 2));
      const emailUsed = run(
        "INSERT INTO mail_email_usage VALUES(?,?,1) ON CONFLICT(day,email) DO UPDATE SET count=count+1 WHERE count<100",
        bucket,
        email,
      );
      if (!emailUsed.changes) fail(429, "rate_limited");
      const code = String(randomInt(100000, 1000000));
      const record = entry || { expiry: 0, left: 0 };
      record.sending = true;
      record.retry = time + 10000;
      mailChallenges.set(key, record);
      try {
        await sendMail(email, code, purpose ? "unbind" : "login");
        record.hash = proof(key, code);
        record.expiry = now() + 300000;
        record.left = 5;
      } catch {
        record.retry = 0;
        fail(502, "mail_failed");
      } finally {
        record.sending = false;
      }
      return { ok: true, retryAfter: 10 };
    }
    if (
      typeof data.label !== "string" ||
      !data.label.trim() ||
      data.label.length > 40 ||
      /[\x00-\x1f]/.test(data.label)
    )
      fail(400, "invalid_label");
    if (entry?.sending) fail(401, "code_pending");
    if (!entry || entry.expiry <= time) fail(401, "code_unavailable");
    if (entry.left <= 0) fail(401, "code_exhausted");
    if (typeof data.code !== "string" || !/^\d{6}$/.test(data.code)) fail(401, "invalid_code");
    entry.left--;
    if (!timingSafeEqual(entry.hash, proof(key, data.code)))
      fail(401, entry.left ? "invalid_code" : "code_exhausted");
    mailChallenges.delete(key);
    return tx(() => {
      const name = "mail:" + key;
      let u = get("SELECT * FROM users WHERE name=?", name);
      if (!u) {
        const id = randomUUID();
        if (betaOnly) run("UPDATE invites SET used=? WHERE id=?", id, invitation(key));
        run(
          "INSERT INTO users(id,name,salt,hash,created) VALUES(?,?,?,?,?)",
          id,
          name,
          "",
          "",
          time,
        );
        audit(id, "email_created");
        u = get("SELECT * FROM users WHERE id=?", id);
      }
      if (u.disabled) fail(403, "disabled");
      return issue(u, "desktop", data.label.trim());
    });
  }
  const pending = new Map();
  async function route(req) {
    const route = req.method + " " + req.url;
    if (route === "GET /health") {
      get("SELECT 1");
      return { status: "ok" };
    }
    if (route === "GET /v1/announcements") {
      try {
        const ip =
          (req.socket.remoteAddress === "127.0.0.1" && req.headers["x-lmp-client"]) ||
          req.socket.remoteAddress;
        limit("ann:" + ip, 120);
        return {
          announcements: db
            .prepare(
              "SELECT id,title,body,level,pinned,created,updated FROM announcements WHERE published=1 AND (expires=0 OR expires>?) ORDER BY pinned DESC,updated DESC LIMIT 20",
            )
            .all(Date.now()),
        };
      } catch {
        return { announcements: [] };
      }
    }

    const control = /^POST \/v1\/control\/(publish|stop|list|select|release|ready)$/.exec(
      route,
    )?.[1];
    const beta = route === "POST /v1/beta/redeem";
    const emailSend = route === "POST /v1/email/send";
    const emailVerify = route === "POST /v1/email/verify";
    const deleteAccount = route === "POST /v1/account/delete";
    const webStart = route === "POST /v1/web/start";
    const webFinish = route === "POST /v1/web/finish";
    const remove = /^DELETE \/v1\/devices\/([0-9a-f-]{36})$/.exec(route);
    const binding =
      /^POST \/v1\/bindings\/(bind|connect|pulse|disconnect|rename|send-remove|remove)$/.exec(
        route,
      )?.[1];
    const login = route === "POST /v1/auth/wechat",
      start = route === "POST /v1/desktop/start",
      poll = route === "POST /v1/desktop/poll",
      approve = route === "POST /v1/desktop/approve";
    if (
      ![
        control,
        beta,
        emailSend,
        emailVerify,
        deleteAccount,
        webStart,
        webFinish,
        login,
        start,
        poll,
        approve,
        remove,
        binding,
        route === "GET /v1/bindings",
        route === "GET /v1/devices",
      ].some(Boolean) &&
      !["GET /v1/me", "POST /v1/logout", "POST /v1/logout-all"].includes(route)
    )
      fail(404, "not_found");
    const ip =
      (req.socket.remoteAddress === "127.0.0.1" && req.headers["x-lmp-client"]) ||
      req.socket.remoteAddress;
    limit("all:" + ip, 240);
    let key, u;
    if (
      !beta &&
      !emailSend &&
      !emailVerify &&
      !webStart &&
      !webFinish &&
      !login &&
      !start &&
      !poll
    ) {
      const match = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization ?? "");
      if (!match) fail(401, "unauthorized");
      key = digest(match[1]);
      u = session(key);
      release.record(req, u, control, fail);
      if (route === "GET /v1/bindings") {
        const devices = db
          .prepare(
            "SELECT b.id,b.kind,b.label,b.seen,b.active=? AS current,s.expires FROM bound_devices b LEFT JOIN wx_sessions s ON s.key=b.active WHERE b.uid=? ORDER BY b.seen DESC",
          )
          .all(key, u.id);
        return {
          devices: devices.map(({ id, kind, label, seen, current, expires }) => ({
            id,
            kind,
            label,
            seen,
            current: !!current,
            online: expires > now() && seen > now() - 90000,
          })),
        };
      }
      if (route === "GET /v1/devices") {
        const devices = db
          .prepare(
            "SELECT d.id,d.label,d.created AS createdAt,s.expires AS expiresAt,d.session_key=? AS current FROM desktop_devices d JOIN wx_sessions s ON d.session_key=s.key WHERE s.uid=? AND s.expires>? ORDER BY d.created DESC",
          )
          .all(key, u.id, now());
        return { devices: devices.map((d) => ({ ...d, current: Boolean(d.current) })) };
      }
      if (remove)
        return tx(() => {
          const changed = run(
            "DELETE FROM wx_sessions WHERE uid=? AND kind='desktop' AND key=(SELECT session_key FROM desktop_devices WHERE id=?)",
            u.id,
            remove[1],
          );
          if (!changed.changes) fail(404, "not_found");
          audit(u.id, "desktop_revoked " + remove[1]);
          return { ok: true };
        });
      if (route === "GET /v1/me") return profile(u);
      if (route === "POST /v1/logout") {
        run("DELETE FROM wx_sessions WHERE key=?", key);
        return { ok: true };
      }
      if (route === "POST /v1/logout-all") {
        run("DELETE FROM wx_sessions WHERE uid=?", u.id);
        return { ok: true };
      }
    }
    if (start || login) limit("auth:" + ip, 30);
    if (start) {
      if (!appId || !secret) fail(503, "wechat_unconfigured");
      const ticket = random(),
        pollToken = random(),
        expiresAt = now() + 120000;
      run("DELETE FROM wx_scan WHERE expires<=?", now());
      run("INSERT INTO wx_scan VALUES(?,?,?,NULL)", digest(ticket), digest(pollToken), expiresAt);
      return { ticket, pollToken, expiresAt };
    }
    if (req.headers["content-type"]?.split(";")[0] !== "application/json")
      fail(415, "json_required");
    const chunks = [];
    let size = 0;
    for await (const buf of req) {
      size += buf.length;
      if (size > 4096) fail(413, "too_large");
      chunks.push(buf);
    }
    let data;
    try {
      data = JSON.parse(Buffer.concat(chunks));
    } catch {
      fail(400, "invalid_json");
    }
    if (!data || Array.isArray(data) || typeof data !== "object") fail(400, "invalid_json");
    if (deleteAccount) {
      if (data.confirm !== "注销账号") fail(400, "confirmation_required");
      const email = typeof data.email === "string" ? data.email.trim().toLowerCase() : "";
      if (u.name.startsWith("mail:") && "mail:" + digest(email) !== u.name)
        fail(403, "email_required");
      return tx(() => {
        // Revoke every credential and remote-control relationship before removing the identity.
        run("DELETE FROM wx_sessions WHERE uid=?", u.id);
        run("DELETE FROM bound_devices WHERE uid=?", u.id);
        run("DELETE FROM wx_identity WHERE uid=?", u.id);
        run("DELETE FROM wx_links WHERE uid=?", u.id);
        run("UPDATE invites SET email=NULL,revoked=COALESCE(revoked,?) WHERE used=?", now(), u.id);
        run("DELETE FROM release_targets WHERE uid=?", u.id);
        run("DELETE FROM app_versions WHERE uid=?", u.id);
        run("DELETE FROM audit WHERE uid=?", u.id);
        run("DELETE FROM users WHERE id=?", u.id);
        if (email) mailChallenges.delete(digest(email));
        return { ok: true };
      });
    }
    if (beta) return redeem(data, ip);
    if (emailSend || emailVerify) return emailLogin(data, emailSend, ip);
    if (control)
      return tx(() => {
        const owner = session(key);
        if (owner.kind !== "desktop" || !owner.name.startsWith("mail:"))
          fail(403, "email_required");
        const required = ["publish", "stop"].includes(control) ? "desktop" : "mobile";
        if (
          !get(
            "SELECT 1 FROM bound_devices WHERE uid=? AND active=? AND kind=?",
            owner.id,
            key,
            required,
          )
        )
          fail(403, "binding_required");
        const time = now();
        run("DELETE FROM control_grants WHERE expires<=?", time);
        if (control === "stop") {
          run("DELETE FROM account_hosts WHERE owner=?", key);
          return { ok: true };
        }
        if (control === "release") {
          run("DELETE FROM control_grants WHERE client=?", key);
          return { ok: true };
        }
        if (control === "publish") {
          const { instance, label, server, pub } = data;
          if (
            typeof instance !== "string" ||
            !/^[0-9a-f-]{36}$/.test(instance) ||
            typeof label !== "string" ||
            !label.trim() ||
            label.length > 80 ||
            typeof server !== "string" ||
            !/^srv_[A-Za-z0-9_-]{12}$/.test(server) ||
            typeof pub !== "string" ||
            !/^[a-zA-Z0-9+/_-]{43}=?$/.test(pub)
          )
            fail(400, "bad_host");
          if (
            get(
              `SELECT 1 FROM account_hosts h JOIN wx_sessions s ON s.key=h.owner
          WHERE h.server=? AND h.owner<>? AND h.seen>? AND s.expires>?`,
              server,
              key,
              time - 15000,
              time,
            )
          )
            fail(409, "host_already_online");
          run(
            "DELETE FROM account_hosts WHERE owner=? AND (instance<>? OR server<>? OR pub<>? OR seen<=?)",
            key,
            instance,
            server,
            pub,
            time - 30000,
          );
          const existing = get("SELECT id FROM account_hosts WHERE owner=?", key);
          const id = existing?.id ?? randomUUID();
          if (!existing) audit(owner.id, "control_enabled " + id);
          run(
            "INSERT INTO account_hosts VALUES(?,?,?,?,?,?,?) ON CONFLICT(owner) DO UPDATE SET label=excluded.label,seen=excluded.seen",
            id,
            key,
            instance,
            label.trim(),
            server,
            pub,
            time,
          );
          if (Array.isArray(data.received))
            for (const hash of data.received.slice(0, 5)) {
              if (typeof hash === "string")
                run("UPDATE control_grants SET ready=1 WHERE host=? AND verifier=?", id, hash);
            }
          const grants = db
            .prepare(
              "SELECT g.verifier,g.expires FROM control_grants g JOIN wx_sessions s ON s.key=g.client WHERE g.host=? AND s.uid=? AND s.expires>?",
            )
            .all(id, owner.id, time);
          return {
            id,
            grants: grants.map((g) => ({
              verifier: g.verifier,
              ttl: Math.min(15000, g.expires - time),
            })),
          };
        }
        const hosts = db
          .prepare(
            "SELECT h.* FROM account_hosts h JOIN wx_sessions s ON h.owner=s.key WHERE s.uid=? AND s.key<>? AND s.expires>? ORDER BY h.seen DESC",
          )
          .all(owner.id, key, time);
        if (control === "list")
          return {
            hosts: hosts.map(({ id, label, seen }) => ({ id, label, online: seen > time - 15000 })),
          };
        const host = hosts.find((h) => h.id === data.id);
        if (!host) fail(404, "host_missing");
        if (host.seen <= time - 15000) fail(409, "host_offline");
        if (control === "ready")
          return {
            ok: !!get(
              "SELECT 1 FROM control_grants WHERE client=? AND host=? AND ready=1",
              key,
              host.id,
            ),
          };
        const ticket = "lmp1_" + random();
        const expires = Math.min(
          time + 3600000,
          get("SELECT expires FROM wx_sessions WHERE key=?", key).expires,
          get("SELECT expires FROM wx_sessions WHERE key=?", host.owner).expires,
        );
        run(
          "INSERT OR REPLACE INTO control_grants VALUES(?,?,?,?,0)",
          key,
          host.id,
          digest(ticket),
          expires,
        );
        audit(owner.id, "control_selected " + host.id);
        return { ticket, serverId: host.server, daemonPublicKeyB64: host.pub };
      });
    if (binding === "send-remove") {
      if (
        typeof data.id !== "string" ||
        !get("SELECT 1 FROM bound_devices WHERE uid=? AND id=?", u.id, data.id)
      )
        fail(404, "not_found");
      if (
        typeof data.email !== "string" ||
        "mail:" + digest(data.email.trim().toLowerCase()) !== u.name
      )
        fail(403, "email_required");
      return emailLogin(data, true, ip, "unbind:" + key + ":" + data.id);
    }
    if (binding)
      return tx(() => {
        const owner = session(key);
        if (owner.kind !== "desktop") fail(403, "desktop_required");
        const { id, proof, label } = data;
        if (
          ["bind", "rename"].includes(binding) &&
          (typeof label !== "string" ||
            !label.trim() ||
            label.length > 40 ||
            /[\x00-\x1f]/.test(label))
        )
          fail(400, "invalid_label");
        if (
          ["bind", "connect", "pulse", "disconnect"].includes(binding) &&
          (typeof proof !== "string" || !/^[a-f0-9]{64}$/.test(proof))
        )
          fail(400, "invalid_proof");
        const kind = data.kind;
        if (["bind", "connect", "pulse"].includes(binding) && !["desktop", "mobile"].includes(kind))
          fail(400, "invalid_kind");
        if (binding === "bind") {
          if (get("SELECT 1 FROM bound_devices WHERE uid=? AND kind=?", owner.id, kind))
            fail(409, "binding_limit");
          if (get("SELECT 1 FROM bound_devices WHERE proof=? OR active=?", digest(proof), key))
            fail(409, "already_bound");
          const device = randomUUID();
          run(
            "INSERT INTO bound_devices VALUES(?,?,?,?,?,?,?)",
            device,
            owner.id,
            digest(proof),
            label.trim(),
            now(),
            key,
            kind,
          );
          audit(owner.id, "bind " + device);
          return { id: device };
        }
        if (typeof id !== "string") fail(400, "invalid_id");
        const row = get("SELECT * FROM bound_devices WHERE id=? AND uid=?", id, owner.id);
        if (!row) fail(404, "not_found");
        if (binding === "remove") {
          const purpose = "unbind:" + key + ":" + id;
          const entry = mailChallenges.get(purpose);
          if (
            !entry ||
            entry.sending ||
            entry.expiry <= now() ||
            entry.left <= 0 ||
            typeof data.code !== "string" ||
            !/^\d{6}$/.test(data.code)
          )
            fail(403, "unbind_code");
          entry.left--;
          if (!timingSafeEqual(entry.hash, proofForRemoval(purpose, data.code)))
            fail(403, "unbind_code");
          mailChallenges.delete(purpose);
          run("DELETE FROM bound_devices WHERE id=?", id);
          if (row.active) run("DELETE FROM wx_sessions WHERE key=?", row.active);
        } else if (binding === "rename") {
          run("UPDATE bound_devices SET label=? WHERE id=?", label.trim(), id);
        } else {
          if (row.proof !== digest(proof)) fail(404, "not_found");
          if (binding !== "disconnect" && row.kind && row.kind !== kind) fail(409, "wrong_kind");
          if (binding !== "connect" && row.active !== key) fail(409, "disconnected");
          if (binding === "disconnect") {
            run("DELETE FROM account_hosts WHERE owner=?", key);
            run("DELETE FROM control_grants WHERE client=?", key);
          }
          if (binding === "connect") {
            if (!row.kind) {
              if (get("SELECT 1 FROM bound_devices WHERE uid=? AND kind=?", owner.id, kind))
                fail(409, "binding_limit");
              run("UPDATE bound_devices SET kind=? WHERE id=?", kind, id);
            }
            if (get("SELECT 1 FROM bound_devices WHERE active=? AND id<>?", key, id))
              fail(409, "already_bound");
            if (row.active && row.active !== key)
              run("DELETE FROM wx_sessions WHERE key=?", row.active);
          }
          if (binding === "pulse" && row.kind === "mobile") {
            const time = now();
            run(
              `UPDATE control_grants SET expires=min(?,(SELECT expires FROM wx_sessions WHERE key=?),
            (SELECT s.expires FROM account_hosts h JOIN wx_sessions s ON s.key=h.owner WHERE h.id=control_grants.host))
            WHERE client=? AND ready=1 AND expires>? AND expires<? AND host IN
            (SELECT h.id FROM account_hosts h JOIN wx_sessions s ON s.key=h.owner
              JOIN bound_devices b ON b.active=s.key WHERE b.kind='desktop' AND s.uid=? AND h.seen>? AND s.expires>?)`,
              time + 3600000,
              key,
              key,
              time,
              time + 600000,
              owner.id,
              time - 15000,
              time,
            );
          }
          run(
            "UPDATE bound_devices SET active=?,seen=? WHERE id=?",
            binding === "disconnect" ? null : key,
            now(),
            id,
          );
        }
        if (binding !== "pulse") audit(owner.id, binding + " " + id);
        return { ok: true };
      });
    if (webStart || webFinish) {
      if (!webId || !webSecret) fail(503, "wechat_web_unconfigured");
      for (const [key, value] of pending) if (value.expiry <= now()) pending.delete(key);
      if (webStart) {
        limit("web:" + ip, 30);
        if (
          typeof data.label !== "string" ||
          !data.label.trim() ||
          data.label.length > 40 ||
          /[\x00-\x1f]/.test(data.label)
        )
          fail(400, "invalid_label");
        if (pending.size >= 2000) fail(429, "busy");
        const state = randomUUID().replaceAll("-", ""),
          verifier = random(),
          expiry = now() + 300000;
        pending.set(state, { hash: digest(verifier), label: data.label.trim(), expiry });
        const url = new URL("https://open.weixin.qq.com/connect/qrconnect");
        url.search = new URLSearchParams({
          appid: webId,
          scope: "snsapi_login",
          response_type: "code",
          redirect_uri: "https://api.letmeplay.cn:8446/v1/web/callback",
          state,
          login_type: "jssdk",
          self_redirect: "true",
        });
        return { url: url.href, state, verifier, expiresAt: expiry };
      }
      const { state, verifier, code } = data;
      if (typeof code !== "string" || !/^[\w-]{1,256}$/.test(code) || typeof verifier !== "string")
        fail(400, "invalid_request");
      const entry = pending.get(state);
      if (!entry || digest(verifier) !== entry.hash) fail(410, "invalid_state");
      pending.delete(state);
      const url = new URL("https://api.weixin.qq.com/sns/oauth2/access_token");
      url.search = new URLSearchParams({
        appid: webId,
        secret: webSecret,
        code,
        grant_type: "authorization_code",
      });
      let result;
      try {
        const response = await request(url, {
          redirect: "error",
          signal: AbortSignal.timeout(6000),
        });
        if (!response.ok) throw Error();
        result = await response.json();
      } catch {
        fail(502, "wechat_unavailable");
      }
      if (
        result?.errcode ||
        typeof result?.openid !== "string" ||
        !result.openid.trim() ||
        typeof result?.access_token !== "string" ||
        !result.access_token
      )
        fail(401, "invalid_code");
      if (!result.unionid) {
        const profile = new URL("https://api.weixin.qq.com/sns/userinfo");
        profile.search = new URLSearchParams({
          access_token: result.access_token,
          openid: result.openid,
          lang: "zh_CN",
        });
        try {
          const r = await request(profile, {
            redirect: "error",
            signal: AbortSignal.timeout(6000),
          });
          if (!r.ok) throw Error();
          const info = await r.json();
          if (info.openid !== result.openid || !info.unionid) throw Error();
          result.unionid = info.unionid;
        } catch {
          fail(502, "unionid_unavailable");
        }
      }
      if (typeof result.unionid !== "string" || !result.unionid.trim())
        fail(502, "unionid_unavailable");
      if (entry.expiry <= now()) fail(410, "invalid_state");
      return identify(webId, result, "desktop", entry.label);
    }
    if (poll || approve) {
      const field = poll ? "pollToken" : "ticket";
      if (
        Object.keys(data).some((k) => k !== field && !(poll && k === "label")) ||
        (data.label !== undefined &&
          (typeof data.label !== "string" ||
            !data.label.trim() ||
            data.label.length > 40 ||
            /[\x00-\x1f]/.test(data.label))) ||
        typeof data[field] !== "string" ||
        !/^[\w-]{43}$/.test(data[field])
      )
        fail(400, "invalid_request");
      return tx(() => {
        if (approve) {
          const actor = session(key);
          if (actor.kind !== "wechat") fail(403, "wechat_required");
          const ok = run(
            "UPDATE wx_scan SET approved=? WHERE ticket=? AND approved IS NULL AND expires>?",
            key,
            digest(data.ticket),
            now(),
          );
          if (!ok.changes) fail(410, "invalid_ticket");
          audit(actor.id, "desktop_approved");
          return { ok: true };
        }
        const row = get(
          "SELECT * FROM wx_scan WHERE poll=? AND expires>?",
          digest(data.pollToken),
          now(),
        );
        if (!row) fail(410, "invalid_ticket");
        if (!row.approved) return { status: "pending" };
        const actor = session(row.approved);
        run("DELETE FROM wx_scan WHERE ticket=?", row.ticket);
        return issue(actor, "desktop", data.label?.trim() || "LMP Desktop");
      });
    }
    if (
      Object.keys(data).length !== 1 ||
      typeof data.code !== "string" ||
      !/^[A-Za-z0-9_-]{1,256}$/.test(data.code)
    )
      fail(400, "invalid_code");
    if (!appId || !secret) fail(503, "wechat_unconfigured");
    const codeKey = digest(data.code);
    run("DELETE FROM wx_codes WHERE expires<=?", now());
    if (!run("INSERT OR IGNORE INTO wx_codes VALUES(?,?)", codeKey, now() + 600000).changes)
      fail(401, "code_used");
    const url = new URL("https://api.weixin.qq.com/sns/jscode2session");
    url.search = new URLSearchParams({
      appid: appId,
      secret,
      js_code: data.code,
      grant_type: "authorization_code",
    });
    let result;
    try {
      const response = await request(url, {
        redirect: "error",
        signal: AbortSignal.timeout(6000),
      });
      if (!response.ok) throw Error();
      result = await response.json();
    } catch {
      fail(502, "wechat_unavailable");
    }
    if ([40029, 40163].includes(result?.errcode)) fail(401, "invalid_code");
    if (result?.errcode === 45011) fail(429, "wechat_busy");
    if (
      (result?.errcode !== undefined && result.errcode !== 0) ||
      typeof result?.openid !== "string" ||
      !result.openid.trim() ||
      typeof result.session_key !== "string" ||
      !result.session_key
    )
      fail(502, "wechat_unavailable");
    return identify(appId, result, "wechat");
  }
  function identify(client, result, kind, label) {
    const subject = digest(JSON.stringify([client, result.openid]));
    const union =
      typeof result.unionid === "string" && result.unionid.trim()
        ? digest(JSON.stringify(["union", result.unionid]))
        : null;
    return tx(() => {
      const known =
        get("SELECT uid FROM wx_identity WHERE subject=?", subject)?.uid ??
        get("SELECT uid FROM wx_links WHERE subject=?", subject)?.uid;
      const linked = union && get("SELECT uid FROM wx_links WHERE subject=?", union)?.uid;
      if (known && linked && linked !== known) fail(409, "identity_conflict");
      let id = known || linked;
      if (!id) {
        if (betaOnly) fail(403, "invite_required");
        id = randomUUID();
        run(
          "INSERT INTO users(id,name,salt,hash,created) VALUES(?,?,?,?,?)",
          id,
          "wx:" + id,
          "",
          "",
          now(),
        );
        audit(id, "wechat_created");
      }
      if (!known) run("INSERT INTO wx_links VALUES(?,?)", subject, id);
      if (union && !linked) run("INSERT INTO wx_links VALUES(?,?)", union, id);
      const user = get("SELECT * FROM users WHERE id=?", id);
      if (user.disabled) fail(403, "disabled");
      return issue(user, kind, label);
    });
  }
  // Only the local gateway calls this route. The daemon still verifies the
  // individual client's ticket during the protected connection handshake.
  function relayEligible(uri) {
    if (!uri?.startsWith("/ws?") || uri.length > 512 || uri.includes("#")) return false;
    const params = new URLSearchParams(uri.slice(4));
    const server = params.get("serverId");
    const role = params.get("role");
    if (
      ["serverId", "role", "v"].some((k) => params.getAll(k).length !== 1) ||
      !/^srv_[A-Za-z0-9_-]{12}$/.test(server) ||
      params.get("v") !== "2" ||
      !["server", "client"].includes(role)
    )
      return false;
    const time = now();
    return !!get(
      `SELECT 1 FROM account_hosts h JOIN wx_sessions s ON s.key=h.owner
      WHERE h.server=? AND h.seen>? AND s.expires>? AND
      (?='server' OR EXISTS (SELECT 1 FROM control_grants g
        JOIN wx_sessions c ON c.key=g.client WHERE g.host=h.id AND g.ready=1
        AND c.uid=s.uid AND c.expires>? AND g.expires>?))`,
      server,
      time - 15000,
      time,
      role,
      time,
      time,
    );
  }
  const extraCorsOrigins = new Set(
    (process.env.LMP_CORS_ORIGINS ?? "")
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean),
  );
  function resolveCorsOrigin(origin) {
    if (typeof origin !== "string" || !origin) return null;
    if (
      origin === "https://app.letmeplay.cn" ||
      origin === "https://letmeplay.cn" ||
      origin === "https://www.letmeplay.cn" ||
      extraCorsOrigins.has(origin) ||
      /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d{1,5})?$/.test(origin)
    ) {
      return origin;
    }
    return null;
  }
  const server = createServer(
    { requestTimeout: 15000, headersTimeout: 10000 },
    async (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Content-Type", "application/json");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Referrer-Policy", "no-referrer");
      const urlPath = (req.url || "/").split("?")[0];
      if (urlPath === "/v1/announcements") {
        res.setHeader("Access-Control-Allow-Origin", "*");
        res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
        res.setHeader("Access-Control-Allow-Headers", "Content-Type");
        if (req.method === "OPTIONS") {
          res.statusCode = 204;
          return res.end();
        }
        res.setHeader("Cache-Control", "public, max-age=15");
      }
      const corsEligible = urlPath.startsWith("/v1/") || urlPath.startsWith("/updates/");
      const corsOrigin = corsEligible ? resolveCorsOrigin(req.headers.origin) : null;
      if (corsOrigin) {
        res.setHeader("Access-Control-Allow-Origin", corsOrigin);
        res.setHeader("Vary", "Origin");
        res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
        res.setHeader(
          "Access-Control-Allow-Headers",
          "Content-Type, Authorization, X-Lmp-Version, X-Lmp-Platform, X-Lmp-Audience",
        );
        res.setHeader("Access-Control-Max-Age", "600");
        if (req.method === "OPTIONS") {
          res.statusCode = 204;
          return res.end();
        }
      }
      if (req.url.startsWith("/updates/")) {
        try {
          return release.serve(req, res);
        } catch {
          res.statusCode = 503;
          return res.end();
        }
      }
      if (req.url.split("?")[0] === "/internal/relay") {
        res.statusCode = 403;
        try {
          if (
            req.socket.remoteAddress === "127.0.0.1" &&
            req.method === "GET" &&
            relayEligible(req.headers["x-forwarded-uri"])
          )
            res.statusCode = 204;
        } catch {
          res.statusCode = 503;
        }
        return res.end();
      }
      if (req.method === "GET" && req.url.split("?")[0] === "/v1/web/callback") {
        const nonce = random();
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.setHeader(
          "Content-Security-Policy",
          "default-src 'none'; script-src 'nonce-" +
            nonce +
            "'; frame-ancestors 'self'; base-uri 'none'",
        );
        res.end(
          '<!doctype html><meta charset="utf-8"><p>请返回账号中心查看登录结果。</p><script nonce="' +
            nonce +
            '">const q=new URLSearchParams(location.search);history.replaceState(null,"",location.pathname);if(parent!==window)parent.postMessage({code:q.get("code"),state:q.get("state")},location.origin)</script>',
        );
        return;
      }
      if (req.url === "/ui.js") req.url = "/account/ui.js";
      if (req.method === "GET" && assets.has(req.url)) {
        res.setHeader(
          "Content-Type",
          req.url === "/account" ? "text/html; charset=utf-8" : "text/javascript; charset=utf-8",
        );
        res.setHeader(
          "Content-Security-Policy",
          "default-src 'self'; frame-src 'self' https://open.weixin.qq.com; img-src data:; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
        );
        res.end(assets.get(req.url));
        return;
      }
      try {
        res.end(JSON.stringify(await route(req)));
      } catch (e) {
        res.statusCode = e.status ?? 500;
        res.end(JSON.stringify({ error: e.status ? e.message : "internal_error" }));
      }
    },
  );
  return { server, admin, close: () => db.close() };
}
