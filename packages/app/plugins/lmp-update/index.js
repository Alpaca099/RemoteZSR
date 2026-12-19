const {
  withMainApplication,
  withAndroidManifest,
  withDangerousMod,
  AndroidConfig,
} = require("expo/config-plugins");
const fs = require("node:fs"),
  path = require("node:path");
module.exports = (config) => {
  if (config.android?.package !== "com.letmeplay.app") return config;
  config = AndroidConfig.Permissions.withPermissions(config, [
    "android.permission.ACCESS_NETWORK_STATE",
    "android.permission.REQUEST_INSTALL_PACKAGES",
    "android.permission.FOREGROUND_SERVICE",
    "android.permission.FOREGROUND_SERVICE_DATA_SYNC",
    "android.permission.POST_NOTIFICATIONS",
  ]);
  config = withMainApplication(config, (mod) => {
    const marker = "PackageList(this).packages.apply {";
    const source = mod.modResults.contents;
    if (!source.includes(marker)) throw Error("LMP registration missing");
    if (!source.includes("add(LmpSyncPackage())"))
      mod.modResults.contents = source.replace(
        marker,
        marker + "\n              add(LmpSyncPackage())",
      );
    return mod;
  });
  config = withAndroidManifest(config, (mod) => {
    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(mod.modResults);
    app.service ??= [];
    app.provider ??= [];
    if (!app.service.some((s) => s.$["android:name"] === ".LmpSyncService"))
      app.service.push({
        $: {
          "android:name": ".LmpSyncService",
          "android:exported": "false",
          "android:stopWithTask": "true",
          "android:foregroundServiceType": "dataSync",
        },
      });
    const key = "com.letmeplay.app.lmpupdate";
    if (!app.provider.some((p) => p.$["android:authorities"] === key))
      app.provider.push({
        $: {
          "android:name": "androidx.core.content.FileProvider",
          "android:authorities": key,
          "android:exported": "false",
          "android:grantUriPermissions": "true",
        },
        "meta-data": [
          {
            $: {
              "android:name": "android.support.FILE_PROVIDER_PATHS",
              "android:resource": "@xml/lmp_update",
            },
          },
        ],
      });
    return mod;
  });
  return withDangerousMod(config, [
    "android",
    (mod) => {
      const root = path.join(mod.modRequest.platformProjectRoot, "app/src/main");
      const dir = path.join(root, "java/com/letmeplay/app");
      fs.mkdirSync(dir, { recursive: true });
      for (const name of ["LmpSyncService.kt", "LmpUpdater.kt"])
        fs.copyFileSync(path.join(__dirname, name), path.join(dir, name));
      fs.mkdirSync(path.join(root, "res/xml"), { recursive: true });
      fs.writeFileSync(
        path.join(root, "res/xml/lmp_update.xml"),
        '<paths><cache-path name="updates" path="lmp-update/"/></paths>',
      );
      return mod;
    },
  ]);
};
