import { createHash, randomUUID } from "node:crypto";
import { join, dirname } from "node:path";
import {
  readFileSync,
  openSync,
  readSync,
  closeSync,
  mkdirSync,
  createReadStream,
  createWriteStream,
  unlinkSync,
  statSync,
} from "node:fs";
import { pipeline } from "node:stream/promises";
const hash = (s) => createHash("sha256").update(s).digest("hex");
const valid = (v) =>
  typeof v === "string" && /^(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})$/.test(v);
const number = (v) => v.split(".").reduce((n, x) => 1000 * n + Number(x), 0);
const platforms = new Set(["windows", "windows-arm64", "android"]);
const isAndroid = (p) => p === "android";
function check(ok, status = 400) {
  if (!ok) throw Object.assign(Error("release"), { status });
}
function digestFile(file) {
  const fd = openSync(file, "r"),
    buffer = Buffer.allocUnsafe(1024 * 1024),
    digest = createHash("sha256");
  try {
    let count;
    while ((count = readSync(fd, buffer, 0, buffer.length, null)))
      digest.update(buffer.subarray(0, count));
    return digest.digest("hex");
  } finally {
    closeSync(fd);
  }
}
export function releases(db, path) {
  function approved(name, sha) {
    // Provision independently from uploads, under the service administrator's control.
    let pins;
    try {
      pins = JSON.parse(readFileSync(join(dirname(path), "trusted-releases.json"), "utf8"));
    } catch {
      check(false, 503);
    }
    check(pins[name] === sha);
  }
  const dir = join(dirname(path), "releases");
  const rawCdnBase = (process.env.LMP_CDN_BASE ?? "").trim();
  let cdnBase = "";
  if (rawCdnBase) {
    let parsed;
    try {
      parsed = new URL(rawCdnBase);
    } catch {
      throw Error("LMP_CDN_BASE must be an https URL");
    }
    if (
      parsed.protocol !== "https:" ||
      parsed.username ||
      parsed.password ||
      parsed.search ||
      parsed.hash
    )
      throw Error("LMP_CDN_BASE must be an https URL without credentials, query or fragment");
    cdnBase = rawCdnBase.replace(/\/+$/, "");
  }
  db.exec(`CREATE TABLE IF NOT EXISTS releases(id TEXT PRIMARY KEY,platform TEXT,version TEXT,name TEXT UNIQUE,bytes INTEGER,sha256 TEXT,sha512 TEXT,notes TEXT DEFAULT '',published INTEGER DEFAULT 0,rollout INTEGER DEFAULT 100,target TEXT DEFAULT '',recipient TEXT DEFAULT '',mandatory INTEGER DEFAULT 0,downloads INTEGER DEFAULT 0);
 CREATE TABLE IF NOT EXISTS release_targets(release TEXT,uid TEXT,completed INTEGER DEFAULT 0,PRIMARY KEY(release,uid));
 CREATE TABLE IF NOT EXISTS app_versions(uid TEXT,platform TEXT,version TEXT,seen INTEGER,previous TEXT,PRIMARY KEY(uid,platform));`);
  const all = (sql, ...a) => db.prepare(sql).all(...a),
    one = (sql, ...a) => db.prepare(sql).get(...a),
    run = (sql, ...a) => db.prepare(sql).run(...a);
  function pick(platform, who = "", account = false) {
    return all(
      "SELECT * FROM releases WHERE platform=? AND published>0 ORDER BY published DESC,rowid DESC",
      platform,
    ).find((r) => {
      if (r.target) return !!who && (account ? r.recipient : r.target) === who;
      return r.rollout === 100 || (!!who && parseInt(hash(who).slice(0, 8), 16) % 100 < r.rollout);
    });
  }
  function record(req, u, control, fail) {
    const p = req.headers["x-lmp-platform"],
      v = req.headers["x-lmp-version"];
    if (!platforms.has(p) || !valid(v)) return;
    const prev = one("SELECT * FROM app_versions WHERE uid=? AND platform=?", u.id, p);
    if (!prev || prev.version !== v || Date.now() - prev.seen > 300000)
      run(
        "INSERT INTO app_versions VALUES(?,?,?,?,?) ON CONFLICT(uid,platform) DO UPDATE SET version=excluded.version,seen=excluded.seen,previous=excluded.previous",
        u.id,
        p,
        v,
        Date.now(),
        prev?.version === v ? prev.previous : prev?.version || "",
      );
    if (!prev || prev.version !== v)
      run(
        "UPDATE release_targets SET completed=? WHERE uid=? AND completed=0 AND release IN(SELECT id FROM releases WHERE platform=? AND version=?)",
        Date.now(),
        u.id,
        p,
        v,
      );
    if (["publish", "select"].includes(control)) {
      const r = pick(p, u.id, true);
      if (r?.mandatory && number(v) < number(r.version)) fail(426, "update_required");
    }
  }
  function serve(req, res) {
    const [, prefix, platform, name, ...extra] = req.url.split("?")[0].split("/");
    const end = (status) => {
      res.statusCode = status;
      res.end();
    };
    if (
      extra.length ||
      prefix !== "updates" ||
      !platforms.has(platform) ||
      !["HEAD", "GET"].includes(req.method)
    )
      return end(404);
    if (name === (isAndroid(platform) ? "latest.json" : "latest.yml")) {
      const h = req.headers["x-lmp-audience"] || "";
      const r = pick(platform, /^[a-f0-9]{64}$/.test(h) ? h : "");
      if (!r) return end(404);
      const file = {
        url: cdnBase ? `${cdnBase}/updates/${platform}/${r.name}` : r.name,
        sha512: r.sha512,
        size: r.bytes,
      };
      const data = {
        version: r.version,
        files: [file],
        path: r.name,
        sha512: r.sha512,
        sha256: r.sha256,
        releaseDate: new Date(r.published).toISOString(),
        releaseNotes: r.notes,
        required: !!r.mandatory,
      };
      return res.end(JSON.stringify(data));
    }
    const blockmap = name.endsWith(".blockmap");
    const binaryName = blockmap ? name.slice(0, -9) : name;
    const r = one(
      "SELECT * FROM releases WHERE platform=? AND name=? AND published>0",
      platform,
      binaryName,
    );
    if (!r) return end(404);
    const file = join(dir, r.id + (blockmap ? ".blockmap" : ""));
    let fileSize = 0;
    try {
      fileSize = statSync(file).size;
    } catch {
      return end(404);
    }
    if (!blockmap && fileSize !== r.bytes) return end(503);
    const totalSize = fileSize;
    let start = 0,
      endByte = totalSize - 1;
    const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || "");
    if (m) {
      start = Number(m[1]);
      if (m[2]) endByte = Math.min(endByte, Number(m[2]));
      if (start > endByte) {
        res.setHeader("Content-Range", "bytes */" + totalSize);
        return end(416);
      }
      res.statusCode = 206;
      res.setHeader("Content-Range", "bytes " + start + "-" + endByte + "/" + totalSize);
    }
    res.setHeader("Accept-Ranges", "bytes");
    res.setHeader(
      "Content-Type",
      blockmap || !isAndroid(platform)
        ? "application/octet-stream"
        : "application/vnd.android.package-archive",
    );
    res.setHeader(
      "Content-Disposition",
      'attachment; filename="' + r.name + (blockmap ? ".blockmap" : "") + '"',
    );
    res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    res.setHeader("Content-Length", endByte - start + 1);
    if (req.method === "HEAD") return res.end();
    if (!req.headers.range && !blockmap)
      res.once("finish", () => {
        if (db.isOpen) run("UPDATE releases SET downloads=downloads+1 WHERE id=?", r.id);
      });
    pipeline(createReadStream(file, { start, end: endByte }), res).catch(() => res.destroy());
  }
  async function upload(req) {
    const platform = req.headers["x-platform"],
      version = req.headers["x-version"];
    check(platforms.has(platform) && valid(version));
    const bytes = Number(req.headers["content-length"]);
    check(Number.isInteger(bytes) && bytes > 1024 * 1024 && bytes <= 524288000, 413);
    const id = randomUUID(),
      name =
        platform === "windows"
          ? "LMP-Setup-" + version + "-x64.exe"
          : platform === "windows-arm64"
            ? "LMP-Setup-" + version + "-arm64.exe"
            : "LMP-Beta-" + version + "-arm64.apk";
    check(!one("SELECT id FROM releases WHERE name=?", name), 409);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = join(dir, id),
      h = createHash("sha256"),
      s = createHash("sha512");
    let magic = Buffer.alloc(0);
    try {
      await pipeline(
        req,
        async function* (source) {
          for await (const b of source) {
            if (magic.length < 4) magic = Buffer.concat([magic, b.subarray(0, 4)]);
            h.update(b);
            s.update(b);
            yield b;
          }
        },
        createWriteStream(file, { flags: "wx", mode: 0o600 }),
      );
      check(
        statSync(file).size === bytes &&
          magic.toString("hex").startsWith(isAndroid(platform) ? "504b0304" : "4d5a"),
      );
      const sha256 = h.digest("hex");
      check(sha256 === req.headers["x-sha256"]);
      approved(name, sha256);
      run(
        "INSERT INTO releases(id,platform,version,name,bytes,sha256,sha512) VALUES(?,?,?,?,?,?,?)",
        id,
        platform,
        version,
        name,
        bytes,
        sha256,
        s.digest("base64"),
      );
      return { id, sha256 };
    } catch (e) {
      try {
        unlinkSync(file);
      } catch {}
      throw e;
    }
  }
  function manage({ action, id, notes, rollout, email = "", mandatory = false }) {
    if (action === "releases")
      return {
        rows: all(
          "SELECT id,platform,version,bytes,sha256,notes,published,rollout,recipient,mandatory,downloads,(SELECT count(*) FROM release_targets WHERE release=releases.id) AS expected,(SELECT count(*) FROM release_targets WHERE release=releases.id AND completed>0) AS upgraded FROM releases ORDER BY rowid DESC",
        ),
        stats: all(
          "SELECT platform,version,count(*) AS total,sum(previous!='') AS changed FROM app_versions GROUP BY platform,version",
        ),
      };
    const row = one("SELECT * FROM releases WHERE id=?", id);
    check(row);
    if (action === "publishRelease")
      check(
        statSync(join(dir, row.id)).size === row.bytes &&
          digestFile(join(dir, row.id)) === row.sha256,
      );
    db.exec("BEGIN IMMEDIATE");
    try {
      if (action === "publishRelease") {
        check(
          typeof notes === "string" &&
            notes.trim() &&
            notes.length <= 600 &&
            Number.isInteger(rollout) &&
            rollout >= 1 &&
            rollout <= 100 &&
            typeof email === "string" &&
            typeof mandatory === "boolean",
        );
        email = email.trim().toLowerCase();
        const recipient = email
          ? one("SELECT id FROM users WHERE name=?", "mail:" + hash(email))?.id
          : "";
        check(!email || recipient);
        check(!(mandatory || email) || rollout === 100);
        if (rollout === 100) {
          for (const device of all(
            "SELECT uid,version FROM app_versions WHERE platform=? AND seen>?",
            row.platform,
            Date.now() - 30 * 86400000,
          )) {
            if (
              (!recipient || device.uid === recipient) &&
              number(device.version) < number(row.version)
            )
              run("INSERT OR IGNORE INTO release_targets(release,uid) VALUES(?,?)", id, device.uid);
          }
        }
        check(
          !all("SELECT version FROM releases WHERE platform=? AND published>0", row.platform).some(
            (r) => number(r.version) > number(row.version),
          ),
          409,
        );
        approved(row.name, row.sha256);
        run(
          "UPDATE releases SET notes=?,published=?,rollout=?,target=?,recipient=?,mandatory=? WHERE id=?",
          notes.trim(),
          Date.now(),
          rollout,
          email ? hash("lmp-release:" + email) : "",
          recipient,
          Number(mandatory),
          id,
        );
      } else {
        check(action === "withdrawRelease" && row.published);
        run("UPDATE releases SET published=0 WHERE id=?", id);
      }
      run(
        "INSERT INTO audit(at,uid,event) VALUES(?,?,?)",
        Date.now(),
        id,
        "ops " + action + " " + row.name,
      );
      db.exec("COMMIT");
      return { ok: true };
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }
  return { serve, record, upload, manage };
}
