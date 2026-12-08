const signingMac = Boolean(process.env.CSC_LINK || process.env.CSC_NAME);

module.exports = {
  appId: "com.openpacketrouter.desktop",
  productName: "OpenPacketRouter",
  asar: true,
  files: [
    "src/**/*",
    "build/icon.png",
    "app-dist/studio/**/*",
    "app-dist/cli/**/*",
    "app-dist/engine/**/*",
    "app-dist/vendor/**/*",
    "app-dist/metadata.json",
    "app-dist/LICENSE",
    "app-dist/NOTICE",
  ],
  // No auto-update: no update metadata (latest*.yml, app-update.yml) is generated and the app contains no updater code.
  publish: null,
  // Only the project extension is registered, never .json/.yaml. Double-clicking a .opr file opens it in the app.
  fileAssociations: [{
    ext: "opr",
    name: "OpenPacketRouter project",
    description: "OpenPacketRouter project",
    mimeType: "application/x-openpacketrouter-project",
    role: "Editor",
    icon: "icon",
  }],
  extraResources: [{from: "app-dist/docs", to: "docs"}],
  afterSign: "tools/notarize.mjs",
  mac: {
    icon: "build/icon.icns",
    target: [{target: "dmg", arch: ["arm64", "x64"]}],
    category: "public.app-category.education",
    artifactName: "${productName}-${version}-${arch}.${ext}",
    notarize: false,
    hardenedRuntime: signingMac,
    ...(signingMac ? {
      entitlements: "build/entitlements.mac.plist",
      entitlementsInherit: "build/entitlements.mac.plist",
    } : {identity: null}),
  },
  win: {icon: "build/icon.ico", target: [{target: "nsis", arch: ["x64"]}, {target: "zip", arch: ["x64"]}]},
  linux: {
    icon: "build/icon.png",
    target: [{target: "AppImage", arch: ["x64", "arm64"]}, {target: "deb", arch: ["x64"]}],
    category: "Education",
    mimeTypes: ["application/x-openpacketrouter-project"],
    maintainer: "OpenPacketRouter contributors <MrPerryAI@users.noreply.github.com>",
    description: "An offline network simulator for teaching, with Studio and a simulated device CLI.",
  },
};
