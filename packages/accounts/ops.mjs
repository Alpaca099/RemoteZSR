import { releases } from "./releases.mjs";
import { DatabaseSync } from "node:sqlite";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { randomUUID, randomBytes, createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { join, dirname } from "node:path";

const day = 86400000;
export function operations(path, port = 3114) {
  const db = new DatabaseSync(path, { open: false });
  if (!path || !readable(path)) throw Error("Account database missing");
  db.open();
  db.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000");
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const one = (sql, ...args) => db.prepare(sql).get(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  one("SELECT id FROM bound_devices LIMIT 1");
  db.exec("CREATE TABLE IF NOT EXISTS ops_invite_notes(id TEXT PRIMARY KEY,note TEXT NOT NULL)");
  db.exec(`CREATE TABLE IF NOT EXISTS announcements(
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    level TEXT NOT NULL DEFAULT 'info',
    pinned INTEGER NOT NULL DEFAULT 0,
    published INTEGER NOT NULL DEFAULT 0,
    created INTEGER NOT NULL,
    updated INTEGER NOT NULL,
    expires INTEGER NOT NULL DEFAULT 0
  )`);
  db.exec(
    "CREATE INDEX IF NOT EXISTS idx_announcements_public ON announcements(published,expires,pinned,updated)",
  );
  const auditTypes = new Set([
    "disable",
    "enable",
    "revoke",
    "plan",
    "unbind",
    "issue",
    "cancelInvite",
    "publishRelease",
    "withdrawRelease",
    "saveAnnouncement",
    "deleteAnnouncement",
  ]);
  function audit({ type = "", uid = "", from = 0, to = 8640000000000000, before = 0, limit = 30 }) {
    check((type === "" || auditTypes.has(type)) && typeof uid === "string" && uid.length <= 36);
    check(
      [from, to, before, limit].every(Number.isSafeInteger) &&
        from >= 0 &&
        to >= from &&
        before >= 0 &&
        limit >= 1 &&
        limit <= 100,
    );
    const rows = all(
      `SELECT rowid AS cursor,at,uid,event FROM audit WHERE event LIKE 'ops %'
      AND (?='' OR event=? OR event LIKE ?) AND (?='' OR uid=?) AND at>=? AND at<=?
      AND (?=0 OR rowid<?) ORDER BY rowid DESC LIMIT ?`,
      type,
      "ops " + type,
      "ops " + type + " %",
      uid,
      uid,
      from,
      to,
      before,
      before,
      limit + 1,
    );
    const more = rows.length > limit;
    return { rows: rows.slice(0, limit), more, next: more ? rows[limit - 1].cursor : 0 };
  }
  function backupStatus() {
    try {
      const d = JSON.parse(readFileSync(join(dirname(path), "backup-status.json"), "utf8"));
      const ok =
        d.status === "ok" &&
        d.restoreVerified === true &&
        Number.isSafeInteger(d.lastSuccessAt) &&
        Date.now() - d.lastSuccessAt < 36 * 3600000;
      return {
        status: ok ? "ok" : "error",
        lastAttemptAt: d.lastAttemptAt,
        lastSuccessAt: d.lastSuccessAt || null,
        verifiedAt: d.verifiedAt || null,
        restoreVerified: d.restoreVerified === true,
        bytes: d.bytes || 0,
        retained: d.retained || 0,
      };
    } catch {
      return { status: "not_configured" };
    }
  }
  const html = readFileSync(new URL("ops.html", import.meta.url));
  const js = readFileSync(new URL("ops.js", import.meta.url));
  function check(value, status = 400) {
    if (!value) throw Object.assign(Error("Request rejected"), { status });
  }
  function overview({ query = "", page = 0 }) {
    check(
      typeof query === "string" &&
        query.length <= 254 &&
        Number.isSafeInteger(page) &&
        page >= 0 &&
        page < 1000000,
    );
    const now = Date.now();
    const midnight = Math.floor((now + 8 * 3600000) / day) * day - 8 * 3600000;
    const q = query.trim().toLowerCase();
    const mail = "mail:" + createHash("sha256").update(q).digest("hex");
    const where = " WHERE (instr(id,?)=1 OR name=? OR ?='')";
    const stats = one(
      `SELECT count(*) AS total,count(*) FILTER(WHERE created>=?) AS fresh,
      count(*) FILTER(WHERE plan!='free' AND expires>?) AS members,
      count(*) FILTER(WHERE plan!='free' AND expires>? AND expires<=?) AS ending,
      count(*) FILTER(WHERE disabled=1) AS blocked,
      (SELECT count(*) FROM bound_devices) AS devices FROM users`,
      midnight,
      now,
      now,
      now + 7 * day,
    );
    const users = all(
      `SELECT id,created,disabled,CASE WHEN expires>? THEN plan ELSE 'free' END AS plan,expires,
      CASE WHEN name LIKE 'mail:%' THEN '邮箱' ELSE '微信' END AS provider,
      (SELECT count(*) FROM bound_devices WHERE uid=users.id) AS devices FROM users` +
        where +
        " ORDER BY created DESC,id LIMIT 21 OFFSET ?",
      now,
      q,
      mail,
      q,
      page * 20,
    );
    Object.assign(
      stats,
      one(
        `SELECT
      count(*) FILTER(WHERE b.kind='desktop') AS desktop,
      count(*) FILTER(WHERE b.kind='mobile') AS mobile,
      count(*) FILTER(WHERE s.expires>? AND b.seen>?) AS recent
      FROM bound_devices b LEFT JOIN wx_sessions s ON s.key=b.active`,
        now,
        now - 90000,
      ),
    );
    return {
      stats,
      users: users.slice(0, 20),
      more: users.length > 20,
      events: all(
        "SELECT at,uid,event FROM audit WHERE event LIKE 'ops %' ORDER BY rowid DESC LIMIT 30",
      ),
    };
  }
  function detail(id) {
    const user = one("SELECT id,disabled,plan,expires FROM users WHERE id=?", id);
    check(user, 404);
    return {
      user,
      devices: all(
        `SELECT b.id,b.label,b.kind,b.seen,COALESCE(s.expires>?,0) AS sessionValid,s.expires AS sessionExpires,(s.expires>? AND b.seen>?) AS online
      FROM bound_devices b LEFT JOIN wx_sessions s ON s.key=b.active WHERE b.uid=? ORDER BY seen DESC`,
        Date.now(),
        Date.now(),
        Date.now() - 90000,
        id,
      ),
      versions: all(
        "SELECT platform,version,previous,seen FROM app_versions WHERE uid=? ORDER BY platform",
        id,
      ),
      sessions: {
        ...one(
          "SELECT count(*) AS total FROM wx_sessions WHERE uid=? AND expires>?",
          id,
          Date.now(),
        ),
        rows: all(
          "SELECT s.kind,s.expires,d.label FROM wx_sessions s LEFT JOIN desktop_devices d ON d.session_key=s.key WHERE s.uid=? AND s.expires>? ORDER BY s.expires DESC",
          id,
          Date.now(),
        ),
      },
      logs: all("SELECT at,event FROM audit WHERE uid=? ORDER BY rowid DESC LIMIT 25", id),
    };
  }
  function health() {
    const integrity = all("PRAGMA quick_check").map((row) => Object.values(row)[0]);
    const foreignKeys = all("PRAGMA foreign_key_check"),
      now = Date.now();
    const counts = one(
      `SELECT
      (SELECT count(*) FROM users) AS users,
      (SELECT count(*) FROM wx_sessions WHERE expires>?) AS sessions,
      (SELECT count(*) FROM invites WHERE used IS NULL AND revoked IS NULL AND expires>?) AS invites,
      (SELECT count(*) FROM releases WHERE published>0) AS published,
      (SELECT count(*) FROM releases WHERE published=0) AS drafts,
      (SELECT count(*) FROM app_versions WHERE seen>?) AS reporting`,
      now,
      now,
      now - 30 * day,
    );
    return {
      status:
        integrity.length === 1 && integrity[0] === "ok" && !foreignKeys.length ? "ok" : "error",
      database: { integrity, foreignKeyIssues: foreignKeys.length },
      counts,
      service: { node: process.versions.node, uptimeSeconds: Math.floor(process.uptime()) },
    };
  }
  function edit({ id, action, plan, days, previous }) {
    check(["disable", "enable", "revoke", "plan", "unbind"].includes(action));
    db.exec("BEGIN IMMEDIATE");
    try {
      const old = detail(id).user;
      check(previous && ["disabled", "plan", "expires"].every((k) => previous[k] === old[k]), 409);
      let log = "ops " + action;
      if (action === "plan") {
        check(["free", "pro", "business"].includes(plan));
        check(plan === "free" || (Number.isInteger(days) && days >= 1 && days <= 3650));
        const expires = plan === "free" ? 0 : Date.now() + days * day;
        run("UPDATE users SET plan=?,expires=? WHERE id=?", plan, expires, id);
        log += " " + old.plan + " -> " + plan + " " + expires;
      } else if (action === "unbind") {
        const row = one(
          "SELECT active FROM bound_devices WHERE uid=? AND id=?",
          id,
          previous.device,
        );
        check(row, 404);
        run("DELETE FROM bound_devices WHERE uid=? AND id=?", id, previous.device);
        if (row.active) run("DELETE FROM wx_sessions WHERE uid=? AND key=?", id, row.active);
        log += " " + previous.device;
      } else {
        if (action !== "revoke")
          run("UPDATE users SET disabled=? WHERE id=?", Number(action === "disable"), id);
        if (action !== "enable") run("DELETE FROM wx_sessions WHERE uid=?", id);
      }
      run("INSERT INTO audit(at,uid,event) VALUES(?,?,?)", Date.now(), id, log);
      db.exec("COMMIT");
      return { ok: true };
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }
  function listInvites(offset, state) {
    check(Number.isSafeInteger(offset) && offset >= 0 && offset <= 1000000);
    const now = Date.now();
    const filters = {
      all: "1",
      used: "i.used IS NOT NULL",
      revoked: "i.used IS NULL AND i.revoked IS NOT NULL",
      expired: "i.used IS NULL AND i.revoked IS NULL AND i.expires<=?",
      active: "i.used IS NULL AND i.revoked IS NULL AND i.expires>? AND i.email IS NULL",
      bound: "i.used IS NULL AND i.revoked IS NULL AND i.expires>? AND i.email IS NOT NULL",
    };
    check(Object.hasOwn(filters, state));
    return all(
      `SELECT i.id,i.tail,i.expires,i.created,i.used,i.revoked,i.email IS NOT NULL AS bound,COALESCE(n.note,'') AS note
        FROM invites i LEFT JOIN ops_invite_notes n ON n.id=i.id WHERE ${filters[state]} ORDER BY i.rowid DESC LIMIT 25 OFFSET ?`,
      ...(["expired", "active", "bound"].includes(state) ? [now] : []),
      offset,
    );
  }
  function invites({ action, id, offset = 0, state = "all", count = 1, days = 7, note = "" }) {
    if (action === "invites") return listInvites(offset, state);
    check(action === "issue" || action === "cancelInvite");
    if (action === "issue")
      check(
        Number.isInteger(count) &&
          count >= 1 &&
          count <= 100 &&
          Number.isInteger(days) &&
          days >= 1 &&
          days <= 365 &&
          typeof note === "string" &&
          note.length <= 120,
      );
    db.exec("BEGIN IMMEDIATE");
    try {
      if (action === "issue") {
        const codes = [],
          created = Date.now(),
          expiresAt = created + days * day;
        for (let i = 0; i < count; i++) {
          const inviteId = randomUUID(),
            code = "LMP-" + randomBytes(16).toString("hex").toUpperCase();
          run(
            "INSERT INTO invites(id,hash,tail,created,expires) VALUES(?,?,?,?,?)",
            inviteId,
            createHash("sha256").update(code).digest("hex"),
            code.slice(-6),
            created,
            expiresAt,
          );
          run("INSERT INTO ops_invite_notes VALUES(?,?)", inviteId, note.trim());
          run("INSERT INTO audit VALUES(?,?,?)", created, inviteId, "ops issue");
          codes.push({ id: inviteId, code });
        }
        db.exec("COMMIT");
        return { ...codes[0], codes, expiresAt };
      }
      check(
        run(
          "UPDATE invites SET revoked=? WHERE id=? AND used IS NULL AND revoked IS NULL",
          Date.now(),
          id,
        ).changes === 1,
        409,
      );
      run("INSERT INTO audit VALUES(?,?,?)", Date.now(), id, "ops cancelInvite");
      db.exec("COMMIT");
      return { ok: true };
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }
  function announcements({
    action,
    id,
    title,
    body,
    level = "info",
    pinned = false,
    published = false,
    expires = 0,
  }) {
    if (action === "announcements")
      return {
        rows: all(
          "SELECT id,title,body,level,pinned,published,created,updated,expires FROM announcements ORDER BY pinned DESC,updated DESC",
        ),
        now: Date.now(),
      };
    if (action === "deleteAnnouncement") {
      check(typeof id === "string" && id.length === 36);
      db.exec("BEGIN IMMEDIATE");
      try {
        check(run("DELETE FROM announcements WHERE id=?", id).changes === 1, 404);
        run(
          "INSERT INTO audit(at,uid,event) VALUES(?,?,?)",
          Date.now(),
          id,
          "ops deleteAnnouncement",
        );
        db.exec("COMMIT");
        return { ok: true };
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    }
    check(action === "saveAnnouncement");
    check(typeof title === "string" && title.trim().length >= 1 && title.trim().length <= 120);
    check(typeof body === "string" && body.trim().length >= 1 && body.trim().length <= 4000);
    check(["info", "warning", "important"].includes(level));
    check(typeof pinned === "boolean" && typeof published === "boolean");
    check(Number.isSafeInteger(expires) && expires >= 0);
    const now = Date.now();
    check(!published || expires === 0 || expires > now);
    const cleanTitle = title.trim();
    const cleanBody = body.trim();
    db.exec("BEGIN IMMEDIATE");
    try {
      if (id === undefined || id === null || id === "") {
        id = randomUUID();
        run(
          "INSERT INTO announcements(id,title,body,level,pinned,published,created,updated,expires) VALUES(?,?,?,?,?,?,?,?,?)",
          id,
          cleanTitle,
          cleanBody,
          level,
          Number(pinned),
          Number(published),
          now,
          now,
          expires,
        );
      } else {
        check(typeof id === "string" && id.length === 36);
        check(one("SELECT id FROM announcements WHERE id=?", id), 404);
        run(
          "UPDATE announcements SET title=?,body=?,level=?,pinned=?,published=?,updated=?,expires=? WHERE id=?",
          cleanTitle,
          cleanBody,
          level,
          Number(pinned),
          Number(published),
          now,
          expires,
          id,
        );
      }
      run(
        "INSERT INTO audit(at,uid,event) VALUES(?,?,?)",
        now,
        id,
        "ops saveAnnouncement " + cleanTitle.slice(0, 60),
      );
      db.exec("COMMIT");
      return { ok: true, id };
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }
  const release = releases(db, path);
  function dispatch(data) {
    const handlers = {
      audit: () => audit(data),
      backupStatus,
      health,
      announcements: () => announcements(data),
      saveAnnouncement: () => announcements(data),
      deleteAnnouncement: () => announcements(data),
      releases: () => release.manage(data),
      publishRelease: () => release.manage(data),
      withdrawRelease: () => release.manage(data),
      invites: () => invites(data),
      issue: () => invites(data),
      cancelInvite: () => invites(data),
      overview: () => overview(data),
      detail: () => detail(data.id),
    };
    if (Object.hasOwn(handlers, data.action)) return handlers[data.action]();
    return edit(data);
  }
  function authorize(req, host, contentType) {
    check(
      req.headers.origin === "http://" + host &&
        req.headers["x-lmp-ops"] === "1" &&
        req.headers["content-type"] === contentType,
      403,
    );
  }
  const server = createServer({ requestTimeout: 1800000 }, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    );
    try {
      const host = "127.0.0.1:" + (typeof port === "string" ? 13114 : server.address().port);
      check(req.headers.host === host, 403);
      if (req.method === "GET" && ["/", "/ops.js"].includes(req.url)) {
        res.setHeader(
          "Content-Type",
          req.url === "/" ? "text/html; charset=utf-8" : "text/javascript; charset=utf-8",
        );
        return res.end(req.url === "/" ? html : js);
      }
      if (req.method === "POST" && req.url === "/upload") {
        authorize(req, host, "application/octet-stream");
        res.setHeader("Content-Type", "application/json");
        return res.end(JSON.stringify(await release.upload(req)));
      }
      check(req.method === "POST" && req.url === "/ops", 404);
      authorize(req, host, "application/json");
      const chunks = [];
      let size = 0;
      for await (const piece of req) {
        size += piece.length;
        check(size <= 16384, 413);
        chunks.push(piece);
      }
      const data = JSON.parse(Buffer.concat(chunks).toString());
      check(data && typeof data === "object");
      if (
        ![
          "overview",
          "invites",
          "issue",
          "releases",
          "health",
          "audit",
          "backupStatus",
          "announcements",
          "saveAnnouncement",
        ].includes(data.action)
      )
        check(typeof data.id === "string" && data.id.length === 36);
      const result = dispatch(data);
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(result));
    } catch (e) {
      const status = e.status || (e instanceof SyntaxError ? 400 : 500);
      if (res.destroyed) return;
      if (res.headersSent) return res.destroy();
      res.writeHead(status, { "Content-Type": "application/json" });
      const codes = {
        500: "internal_error",
        409: "conflict",
        413: "invalid_size",
        503: "unavailable",
        403: "forbidden",
      };
      res.end(JSON.stringify({ error: codes[status] || "invalid_request" }));
    }
  });
  server.on("close", () => db.close());
  return typeof port === "string" ? server.listen(port) : server.listen(port, "127.0.0.1");
}
import { existsSync as readable } from "node:fs";
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url)
  operations(process.argv[2], process.argv[3] || "/run/lmp-ops/admin.sock");
