import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { chromium } from "playwright";
import { accounts } from "./accounts.mjs";
import { operations } from "./ops.mjs";

test(
  "operations browser navigation, actions and connection failures",
  { timeout: 90000 },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "lmp-ops-ui-")),
      path = join(dir, "accounts.sqlite");
    let code;
    const account = accounts(path, {
      sendMail: async (_, value) => {
        code = value;
      },
    });
    account.server.listen(0, "127.0.0.1");
    await once(account.server, "listening");
    const server = operations(path, 0);
    await once(server, "listening");
    let browser;
    t.after(async () => {
      await browser?.close();
      for (const s of [server, account.server]) {
        s.closeAllConnections();
        await new Promise((resolve) => s.close(resolve));
      }
      account.close();
      rmSync(dir, { recursive: true, force: true });
    });
    const origin = "http://127.0.0.1:" + server.address().port;
    const app = "http://127.0.0.1:" + account.server.address().port + "/v1/";
    await fetch(app + "email/send", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "ui@example.org" }),
    });
    const login = await (
      await fetch(app + "email/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "ui@example.org", code, label: "UI Test PC" }),
      })
    ).json();
    await fetch(app + "bindings/bind", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + login.token },
      body: JSON.stringify({ kind: "desktop", label: "UI Test PC", proof: "f".repeat(64) }),
    });
    const fixture = new DatabaseSync(path);
    fixture
      .prepare("INSERT INTO app_versions VALUES(?,?,?,?,?)")
      .run(login.user.id, "windows", "0.23.1", Date.now() - 1000, "");
    for (let i = 0; i < 40; i++)
      fixture
        .prepare("INSERT INTO audit VALUES(?,?,?)")
        .run(Date.now() - 1000, login.user.id, "ops enable");
    fixture.close();
    browser = await chromium.launch({
      channel: process.env.LMP_TEST_BROWSER || "msedge",
      headless: true,
    });
    const page = await browser.newPage(),
      pageErrors = [];
    page.on("pageerror", (e) => pageErrors.push(e.message));
    await page.goto(origin);
    await page.waitForFunction(() => document.querySelectorAll("#stats article").length === 9);
    assert.equal(await page.locator("[data-panel]:visible").count(), 1);
    await page.click('[data-tab="system"]');
    await page.click("#refreshHealth");
    await page.waitForFunction(
      () => document.querySelector("#healthStatus").textContent === "自检通过",
    );
    assert.match(await page.locator("#healthDetails").innerText(), /近30天上报客户端.*1/);
    await page.waitForFunction(() =>
      document.querySelector("#backupStatus").textContent.includes("尚未配置"),
    );
    writeFileSync(
      join(dir, "backup-status.json"),
      JSON.stringify({
        status: "ok",
        lastAttemptAt: Date.now(),
        lastSuccessAt: Date.now(),
        verifiedAt: Date.now(),
        restoreVerified: true,
        bytes: 2048,
        retained: 1,
      }),
    );
    await page.click("#refreshBackup");
    await page.waitForFunction(() =>
      document.querySelector("#backupStatus").textContent.includes("备份正常"),
    );
    await page.click('[data-tab="users"]');
    await page.locator("#users button").click();
    await page.waitForSelector("#detail[open]");
    assert.match(await page.locator("#devices").innerText(), /UI Test PC.*关联登录有效/);
    assert.match(await page.locator("#userVersions").innerText(), /Windows 0.23.1/);
    assert.match(await page.locator("#sessions").innerText(), /有效登录共 1 个/);
    await page.click("#close");
    await page.click('[data-tab="invites"]');
    await page.fill("#inviteCount", "3");
    await page.fill("#inviteDays", "14");
    await page.fill("#inviteNote", "浏览器测试");
    await page.click("#issue");
    await page.waitForFunction(() => document.querySelectorAll("#codes tr").length === 3);
    assert.equal(
      (await page.locator("#invitation").innerText()).match(/LMP-[A-F0-9]{32}/g).length,
      3,
    );
    page.once("dialog", (dialog) => dialog.accept());
    await page.locator("#codes button").first().click();
    await page.waitForFunction(() =>
      document.querySelector("#notice").textContent.includes("已撤销"),
    );
    await page.selectOption("#inviteState", "revoked");
    await page.waitForFunction(() => document.querySelectorAll("#codes tr").length === 1);
    await page.click('[data-tab="audit"]');
    await page.selectOption("#auditType", "issue");
    await page.click("#searchAudit");
    await page.waitForFunction(() => document.querySelectorAll("#recent p").length === 3);
    assert.match(await page.locator("#recent").innerText(), /生成邀请码/);
    await page.selectOption("#auditType", "");
    await page.click("#searchAudit");
    await page.waitForFunction(() => !document.querySelector("#auditNext").disabled);
    await page.click("#auditNext");
    await page.waitForFunction(() => !document.querySelector("#auditPrev").disabled);
    await page.click("#auditPrev");
    await page.waitForFunction(() => document.querySelector("#auditPrev").disabled);
    await page.click('[data-tab="versions"]');
    const body = Buffer.alloc(1100000);
    body.write("MZ");
    writeFileSync(
      join(dir, "trusted-releases.json"),
      JSON.stringify({
        "LMP-Setup-0.23.3-x64.exe": createHash("sha256").update(body).digest("hex"),
      }),
    );
    await page.setInputFiles("#binary", {
      name: "LMP-Setup-0.23.3-x64.exe",
      mimeType: "application/octet-stream",
      buffer: body,
    });
    await page.click("#upload");
    await page.waitForFunction(() =>
      document.querySelector("#uploadStatus").textContent.includes("校验通过"),
    );
    await page.waitForFunction(() => !!document.querySelector("#candidate").value);
    const selected = await page.inputValue("#candidate");
    await page.fill("#notes", "本次发布说明");
    await page.fill("#percent", "25");
    await page.click("#reloadVersions");
    await page.waitForFunction(() => !document.querySelector("#reloadVersions").disabled);
    assert.equal(await page.inputValue("#candidate"), selected);
    assert.equal(await page.inputValue("#notes"), "本次发布说明");
    assert.equal(await page.inputValue("#percent"), "25");
    let preview = "";
    page.once("dialog", async (dialog) => {
      preview = dialog.message();
      await dialog.accept();
    });
    await page.click("#publish");
    await page.waitForFunction(
      () => document.querySelector("#notice").textContent === "版本发布成功",
    );
    assert.match(preview, /本次发布说明/);
    assert.match(preview, /25%/);
    page.once("dialog", (dialog) => dialog.accept());
    await page.locator("#versions button").click();
    await page.waitForFunction(
      () => document.querySelector("#notice").textContent === "版本已撤回",
    );
    // A real duplicate upload reports the server conflict in place.
    await page.click("#upload");
    await page.waitForFunction(() =>
      document.querySelector("#uploadStatus").textContent.includes("版本重复"),
    );
    const hangUpload = async () => {};
    await page.route("**/upload", hangUpload);
    await page.click("#upload");
    await page.waitForFunction(
      () =>
        document.querySelector("#uploadStatus").textContent.includes("上传中") ||
        document.querySelector("#uploadStatus").textContent.includes("SHA-256"),
    );
    await page.click("#cancelUpload");
    await page.waitForFunction(() =>
      document.querySelector("#uploadStatus").textContent.includes("取消"),
    );
    await page.unroute("**/upload", hangUpload);
    await page.click('[data-tab="system"]');
    const failHealth = async (route) => {
      if (route.request().postDataJSON().action === "health") await route.abort();
      else await route.continue();
    };
    await page.route("**/ops", failHealth);
    await page.click("#refreshHealth");
    await page.waitForFunction(() =>
      document.querySelector("#healthStatus").textContent.includes("连接中断"),
    );
    assert.equal(await page.isEnabled("#refreshHealth"), true);
    await page.unroute("**/ops", failHealth);
    await page.clock.install();
    const hangHealth = async (route) => {
      if (route.request().postDataJSON().action !== "health") await route.continue();
    };
    await page.route("**/ops", hangHealth);
    await page.click("#refreshHealth");
    await page.clock.fastForward(31000);
    await page.waitForFunction(() =>
      document.querySelector("#healthStatus").textContent.includes("请求超时"),
    );
    await page.unroute("**/ops", hangHealth);
    await page.click("#refreshHealth");
    await page.waitForFunction(
      () => document.querySelector("#healthStatus").textContent === "自检通过",
    );
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await page.locator("[data-panel]:visible").count(), 1);
    assert.deepEqual(pageErrors, []);
  },
);
