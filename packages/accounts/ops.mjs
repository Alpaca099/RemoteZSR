import { DatabaseSync } from "node:sqlite";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";

const day = 86400000;
export function operations(path, port = 3114) {
  const db = new DatabaseSync(path, { open: false });
  if (!path || !readable(path)) throw Error("Account database missing");
  db.open();
  db.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000");
  const all = (sql,...args) => db.prepare(sql).all(...args);
  const one = (sql,...args) => db.prepare(sql).get(...args);
  const run = (sql,...args) => db.prepare(sql).run(...args);
  one("SELECT id FROM bound_devices LIMIT 1");
  const html = readFileSync(new URL("ops.html", import.meta.url));
  const js = readFileSync(new URL("ops.js", import.meta.url));
  function check(value, status=400) {
    if (!value) throw Object.assign(Error("Request rejected"), { status });
  }
  function overview({query="", page=0}) {
    check(typeof query==="string" && query.length<=254 && Number.isSafeInteger(page) && page>=0 && page<1000000);
    const now = Date.now();
    const midnight = Math.floor((now+8*3600000)/day)*day-8*3600000;
    const q = query.trim().toLowerCase();
    const mail = "mail:"+createHash("sha256").update(q).digest("hex");
    const where = " WHERE (instr(id,?)=1 OR name=? OR ?='')";
    const stats = one(`SELECT count(*) AS total,count(*) FILTER(WHERE created>=?) AS fresh,
      count(*) FILTER(WHERE plan!='free' AND expires>?) AS members,
      count(*) FILTER(WHERE plan!='free' AND expires>? AND expires<=?) AS ending,
      count(*) FILTER(WHERE disabled=1) AS blocked,
      (SELECT count(*) FROM bound_devices) AS devices FROM users`,midnight,now,now,now+7*day);
    const users = all(`SELECT id,created,disabled,CASE WHEN expires>? THEN plan ELSE 'free' END AS plan,expires,
      CASE WHEN name LIKE 'mail:%' THEN '邮箱' ELSE '微信' END AS provider,
      (SELECT count(*) FROM bound_devices WHERE uid=users.id) AS devices FROM users`+where+
      " ORDER BY created DESC,id LIMIT 21 OFFSET ?",now,q,mail,q,page*20);
    return { stats, users:users.slice(0,20),more:users.length>20,
      events:all("SELECT at,uid,event FROM audit WHERE event LIKE 'ops %' ORDER BY rowid DESC LIMIT 30") };
  }
  function detail(id) {
    const user = one("SELECT id,disabled,plan,expires FROM users WHERE id=?",id);
    check(user,404);
    return {user, devices:all(`SELECT b.id,b.label,b.seen,(s.expires>? AND b.seen>?) AS online
      FROM bound_devices b LEFT JOIN wx_sessions s ON s.key=b.active WHERE b.uid=? ORDER BY seen DESC`,Date.now(),Date.now()-90000,id),
      logs:all("SELECT at,event FROM audit WHERE uid=? ORDER BY rowid DESC LIMIT 25",id)};
  }
  function edit({id,action,plan,days,previous}) {
    check(["disable","enable","revoke","plan","unbind"].includes(action));
    db.exec("BEGIN IMMEDIATE");
    try {
      const old = detail(id).user;
      check(previous && ["disabled","plan","expires"].every(k=>previous[k]===old[k]),409);
      let log = "ops "+action;
      if(action==="plan"){
        check(["free","pro","business"].includes(plan));
        check(plan==="free" || (Number.isInteger(days) && days>=1 && days<=3650));
        const expires=plan==="free"?0:Date.now()+days*day;
        run("UPDATE users SET plan=?,expires=? WHERE id=?",plan,expires,id);
        log+=" "+old.plan+" -> "+plan+" "+expires;
      } else if(action==="unbind"){
        const row=one("SELECT active FROM bound_devices WHERE uid=? AND id=?",id,previous.device);
        check(row,404);
        run("DELETE FROM bound_devices WHERE uid=? AND id=?",id,previous.device);
        if(row.active) run("DELETE FROM wx_sessions WHERE uid=? AND key=?",id,row.active);
        log+=" "+previous.device;
      } else {
        if(action!=="revoke") run("UPDATE users SET disabled=? WHERE id=?",Number(action==="disable"),id);
        if(action!=="enable") run("DELETE FROM wx_sessions WHERE uid=?",id);
      }
      run("INSERT INTO audit(at,uid,event) VALUES(?,?,?)",Date.now(),id,log);
      db.exec("COMMIT");
      return {ok:true};
    } catch(e){db.exec("ROLLBACK");throw e}
  }
  const server=createServer(async(req,res)=>{
    res.setHeader("Cache-Control","no-store");
    res.setHeader("X-Content-Type-Options","nosniff");
    res.setHeader("Content-Security-Policy","default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    try {
      const host="127.0.0.1:"+(typeof port==="string"?13114:server.address().port);
      check(req.headers.host===host,403);
      if(req.method==="GET" && ["/","/ops.js"].includes(req.url)){
        res.setHeader("Content-Type",req.url==="/"?"text/html; charset=utf-8":"text/javascript; charset=utf-8");
        return res.end(req.url==="/"?html:js);
      }
      check(req.method==="POST" && req.url==="/ops",404);
      check(req.headers.origin==="http://"+host && req.headers["x-lmp-ops"]==="1" && req.headers["content-type"]==="application/json",403);
      const chunks=[];
      let size=0;
      for await(const piece of req){size+=piece.length;check(size<=4096,413);chunks.push(piece)}
      const data=JSON.parse(Buffer.concat(chunks).toString());
      check(data && typeof data==="object");
      if(data.action!=="overview") check(typeof data.id==="string" && data.id.length===36);
      const result=data.action==="overview"?overview(data):data.action==="detail"?detail(data.id):edit(data);
      res.setHeader("Content-Type","application/json");
      res.end(JSON.stringify(result));
    }catch(e){res.writeHead(e.status || (e instanceof SyntaxError?400:500));res.end("{}")}
  });
  server.on("close",()=>db.close());
  return typeof port==="string"?server.listen(port):server.listen(port,"127.0.0.1");
}
import { existsSync as readable } from "node:fs";
if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url)
  operations(process.argv[2],process.argv[3] || "/run/lmp-ops/admin.sock");

