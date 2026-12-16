import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const target = process.argv[2] ?? "arm64";
const architectures = {
  universal: "armeabi-v7a,arm64-v8a,x86,x86_64",
  arm64: "arm64-v8a",
  x86_64: "x86_64",
  emulator: "x86_64",
}[target];
if (!architectures) {
  throw new Error(`Unknown APK target: ${target}. Use arm64, x86_64, emulator, or universal.`);
}

const isWin = process.platform === "win32";
const root = fileURLToPath(new URL("..", import.meta.url));
const app = path.join(root, "packages/app");
const env = {
  ...process.env,
  APP_VARIANT: process.env.APP_VARIANT ?? "production",
  // Default to China GMS-free Android build (keeps camera QR scanning, skips Firebase/FCM)
  LMP_CN_ANDROID: process.env.LMP_CN_ANDROID ?? "1",
  PASEO_DIAGNOSTIC_BUILD_TIME: new Date().toISOString(),
  PASEO_DIAGNOSTIC_REVISION:
    execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: root, encoding: "utf8" }).trim() +
    (execFileSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" }).trim()
      ? "-dirty"
      : ""),
};

function run(command, args, cwd) {
  const result = spawnSync(command, args, {
    cwd,
    env,
    stdio: "inherit",
    shell: isWin && /\.(cmd|bat)$/i.test(command),
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

const npmCmd = isWin ? "npm.cmd" : "npm";
const npxCmd = isWin ? "npx.cmd" : "npx";
const gradleCmd = isWin ? path.join(app, "android", "gradlew.bat") : "./gradlew";

run(npmCmd, ["run", "build:app-deps"], root);
run(npxCmd, ["expo", "prebuild", "--platform", "android", "--no-install"], app);
// Gradle does not track Metro's environment flags. Always regenerate the JS artifact cleanly.
rmSync(path.join(app, "android/app/build/generated/assets"), { recursive: true, force: true });
run(
  gradleCmd,
  [
    "assembleRelease",
    "--no-daemon",
    "--max-workers=2",
    "-Dorg.gradle.parallel=false",
    `-PreactNativeArchitectures=${architectures}`,
  ],
  path.join(app, "android"),
);

const destination = path.join(root, `artifacts/lmp-android-${target}.apk`);
mkdirSync(path.dirname(destination), { recursive: true });
copyFileSync(path.join(app, "android/app/build/outputs/apk/release/app-release.apk"), destination);
console.log(`\nBuilt Let Me Play (LMP) Android APK: ${destination}\n`);
