import { accounts } from "./accounts.mjs";
import { mkdirSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
process.umask(0o077);
const [action, name, plan, n] = process.argv.slice(2);
const path = process.env.LMP_DB
  ? resolve(process.env.LMP_DB)
  : fileURLToPath(new URL("./data/accounts.sqlite", import.meta.url));
mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
const app = accounts(path, {
  sendMail:
    process.env.LMP_RESEND_KEY && process.env.LMP_MAIL_FROM
      ? async (email, code, purpose) => {
          const res = await fetch("https://api.resend.com/emails", {
            method: "POST",
            redirect: "error",
            signal: AbortSignal.timeout(6500),
            headers: {
              "Content-Type": "application/json",
              Authorization: "Bearer " + process.env.LMP_RESEND_KEY,
            },
            body: JSON.stringify({
              from: process.env.LMP_MAIL_FROM,
              to: [email],
              subject: purpose === "unbind" ? "LMP 设备解绑验证码" : "Let Me Play 登录验证码",
              text:
                (purpose === "unbind" ? "您正在解绑设备，解绑验证码为 " : "本次登录验证码为 ") +
                code +
                "，5 分钟内有效。请勿转发。若非本人操作，请忽略。",
            }),
          });
          if (!res.ok || !(await res.json()).id) throw Error("mail delivery failed");
        }
      : undefined,
  webId: process.env.LMP_WX_WEB_APPID,
  webSecret: process.env.LMP_WX_WEB_SECRET,
  appId: process.env.LMP_WX_APPID,
  secret: process.env.LMP_WX_SECRET,
});
if (action === "serve") {
  const port = Number(process.env.LMP_ACCOUNT_PORT || 3103);
  app.server.listen(port, "127.0.0.1", () =>
    console.log("LMP accounts listening on 127.0.0.1:" + port),
  );
  for (const signal of ["SIGINT", "SIGTERM"])
    process.once(signal, () => app.server.close(() => app.close()));
} else {
  try {
    console.log(app.admin(action, name, plan, Number(n)));
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  } finally {
    app.close();
  }
}
