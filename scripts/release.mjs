// npm run release 0.2.0 "What is new"
// Builds that version, signs it and puts it on GitHub, where every copy of the app finds it.
// It publishes android/ClankerGUI.apk as it is, so build that first if the phone app changed, with a higher versionCode.
import { execFileSync, execSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, join } from "node:path";

const REPO = "DingoDevYT/ClankerGUI";
const KEY = "src-tauri/updater.key";
const APK = "android/ClankerGUI.apk";
const BUILT = "android/build/outputs/apk/release";

const stop = (why) => {
  console.error(why);
  process.exit(1);
};
const run = (command, env = {}) => execSync(command, { stdio: "inherit", env: { ...process.env, ...env } });
const read = (file, ...args) => execFileSync(file, args, { encoding: "utf8" }).trim();

// Some copies of Git cannot find their own shell, which signing in to GitHub needs.
process.env.PATH = join(read("git", "--exec-path"), "../../../bin") + delimiter + process.env.PATH;

const [version, notes = `ClankerGUI ${version}`] = process.argv.slice(2);
if (!/^\d+\.\d+\.\d+$/.test(version ?? "")) stop('Say which version, such as: npm run release 0.2.0 "What is new"');
for (const file of [KEY, APK]) if (!existsSync(file)) stop(`${file} is missing.`);
if (read("git", "branch", "--show-current") !== "main") stop("Switch to the main branch first.");
if (read("git", "status", "--porcelain")) stop("Commit your changes first, so the release matches the code.");
if (read("git", "ls-remote", "--tags", "origin", `v${version}`)) stop(`Version ${version} is already out.`);

// Phones go by this to see whether there is a newer app, so it has to be about this very file.
const { versionCode, versionName, outputFile } = JSON.parse(readFileSync(join(BUILT, "output-metadata.json"), "utf8")).elements[0];
if (!readFileSync(join(BUILT, outputFile)).equals(readFileSync(APK))) stop(`${APK} is not the one that was built last. Build the phone app again.`);

// First, so that a sign-in problem shows before the long build.
run("git push origin main");
run("npm test");
run(`npm version ${version} --no-git-tag-version --allow-same-version`);
// Signed updates need the key, so an ordinary build leaves them out.
run("npx tauri build --config src-tauri/release.conf.json", {
  TAURI_SIGNING_PRIVATE_KEY: readFileSync(KEY, "utf8"),
  TAURI_SIGNING_PRIVATE_KEY_PASSWORD: "",
  // Keeps the name of this PC's user out of the app.
  CARGO_ENCODED_RUSTFLAGS: ["--remap-path-prefix", `${homedir()}=~`].join("\x1f"),
});

const built = `src-tauri/target/release/bundle/nsis/ClankerGUI_${version}_x64-setup.exe`;
const folder = mkdtempSync(join(tmpdir(), "clankergui-"));
const setup = join(folder, "ClankerGUI-Setup.exe");
const latest = join(folder, "latest.json");
const about = join(folder, "notes.md");
const phone = join(folder, "phone.json");
copyFileSync(built, setup);
writeFileSync(about, notes);
writeFileSync(phone, JSON.stringify({ versionCode, versionName }));
writeFileSync(latest, JSON.stringify({
  version,
  notes,
  pub_date: new Date().toISOString(),
  platforms: {
    "windows-x86_64": {
      signature: readFileSync(`${built}.sig`, "utf8"),
      url: `https://github.com/${REPO}/releases/download/v${version}/ClankerGUI-Setup.exe`,
    },
  },
}, null, 2));

if (read("git", "status", "--porcelain")) run(`git commit -am "Version ${version}"`);
run("git push origin main");
run(`gh release create v${version} "${setup}" "${APK}" "${latest}" "${phone}" --repo ${REPO} --target main --title "ClankerGUI ${version}" --notes-file "${about}"`);
