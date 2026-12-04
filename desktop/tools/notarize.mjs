import {mkdtempSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {spawnSync} from "node:child_process";

export default async function notarize({electronPlatformName, appOutDir, packager}) {
  const {CSC_LINK, CSC_NAME, APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD, APPLE_TEAM_ID} = process.env;
  if (electronPlatformName !== "darwin" || !(CSC_LINK || CSC_NAME) ||
      !APPLE_ID || !APPLE_APP_SPECIFIC_PASSWORD || !APPLE_TEAM_ID) return;

  const bundle = path.join(appOutDir, packager.appInfo.productFilename + ".app");
  const work = mkdtempSync(path.join(tmpdir(), "opr-notary-"));
  const zip = path.join(work, "OpenPacketRouter.zip");
  function run(command, args) {
    const result = spawnSync(command, args, {stdio: "inherit"});
    if (result.error || result.status !== 0) throw new Error(`${command} failed during notarization.`);
  }
  try {
    run("ditto", ["-c", "-k", "--keepParent", bundle, zip]);
    run("xcrun", ["notarytool", "submit", zip, "--wait", "--apple-id", APPLE_ID,
      "--password", APPLE_APP_SPECIFIC_PASSWORD, "--team-id", APPLE_TEAM_ID]);
    run("xcrun", ["stapler", "staple", bundle]);
  } finally { rmSync(work, {recursive: true, force: true}); }
}
