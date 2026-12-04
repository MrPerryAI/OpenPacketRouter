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
  win: {icon: "build/icon.ico", target: [{target: "nsis", arch: ["x64"]}]},
  linux: {
    icon: "build/icon.png",
    target: ["AppImage", "deb"],
    category: "Education",
    maintainer: "OpenPacketRouter contributors <MrPerryAI@users.noreply.github.com>",
    description: "An offline network simulator for teaching, with Studio and a simulated device CLI.",
  },
};
