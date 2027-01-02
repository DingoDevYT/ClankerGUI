# Helping with ClankerGUI

Ideas, bug reports and changes are welcome.

- **Something is broken, or you miss something**: [open an issue](https://github.com/DingoDevYT/ClankerGUI/issues/new/choose). Leave out what is private: chats, names, folders, and anything that looks like a key.
- **A new look**: that needs no code. See [docs/styles.md](docs/styles.md).
- **A change to the app**: [docs/customize.md](docs/customize.md) has a recipe for most kinds, and [AGENTS.md](AGENTS.md) the rules and the checks to run. You can also open this folder in ClankerGUI and ask Claude for the change: it reads those rules by itself.

Keep a pull request to one change, and say what you tried it with. By sending one you agree that it is under the [MIT license](LICENSE) like the rest.

## Build it yourself

You need [Node.js](https://nodejs.org) and what [Tauri needs on Windows](https://tauri.app/start/prerequisites/).

```
npm install
npm run tauri dev      # run with live reload
npm run tauri build    # app and installer in src-tauri/target/release
npm test               # interface tests
cd src-tauri && cargo test
```

The Android app is in `android`. It needs JDK 17 in `JAVA_HOME`, the Android SDK, and a signing key of your own: `android/release.jks` with the alias `clankergui`, and its password in `android/keystore.properties` as `password=…`. Then run `gradlew.bat assembleRelease`. Phones only take a new app with a higher `versionCode`. Keep both files safe and private, because without them no update can install over the version on your phone.

## Publish a new version

Commit your changes, then:

```
npm run release 0.2.0 "What is new"
```

It tests, builds and signs that version and puts it in the repo's releases, where every copy of the app finds it. After that, GitHub installs it on a clean Windows and looks whether it opens. `src-tauri/updater.key` signs updates. Keep it safe and private: whoever has it can update everyone's app, and without it nobody's app accepts another update.

In a fork, make your own key with `npx tauri signer generate -w src-tauri/updater.key`, put its public half in `src-tauri/tauri.conf.json`, and change the repo's name there, in `scripts`, in `Install or open ClankerGUI.cmd` and in `android/src/main/kotlin/com/clankergui/phone/Updates.kt`.

## Something private

Found a way for a phone, a style or a web page to do more than it should? Please open an issue that only says so, without how, and you will get a private way to send the rest.
