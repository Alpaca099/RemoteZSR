const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
module.exports = (root) => {
  for (const name of ["transaction.ps1", "startup.ps1", "recovery.ps1"]) {
    fs.copyFileSync(path.join(__dirname, name), path.join(root, name));
  }
  fs.writeFileSync(
    path.join(root, "LMP-Repair.cmd"),
    "@echo off\r\n" +
      'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0recovery.ps1" -Repair\r\n' +
      "pause\r\n",
  );
  const manifest = {};
  for (const file of fs.readdirSync(root, { recursive: true })) {
    const full = path.join(root, file);
    if (file !== "lmp-files.json" && fs.statSync(full).isFile())
      manifest[file] = crypto.createHash("sha256").update(fs.readFileSync(full)).digest("hex");
  }
  for (const file of [
    "LMP.exe",
    "resources\\app.asar",
    "snapshot_blob.bin",
    "v8_context_snapshot.bin",
    "resources.pak",
  ])
    if (!manifest[file]) throw Error("Missing " + file);
  fs.writeFileSync(path.join(root, "lmp-files.json"), JSON.stringify(manifest));
};
