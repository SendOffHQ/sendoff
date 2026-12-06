# SendOff for Android

A Trusted Web Activity: the app opens https://sendoff.run full screen in the
phone's own Chrome. Everything it does is the site, so a site deploy reaches
the app straight away with no store release. A new build is only needed for
the app's shell: name, icon, colours, or Android's yearly target level.

- App id: `run.sendoff.app` (permanent once uploaded to Play)
- Opens `https://sendoff.run/app/?app=android`. The `app` parameter tells the
  site it is inside the app (`Race.app` in `lib/race-core.js`), which hides
  Install app and the Pro upgrade and billing buttons: Play's rules say a
  digital subscription is bought through Play inside an app.
- Built with Google's Android Browser Helper (`androidbrowserhelper`).

## One time: the upload key

Play holds the key that signs the app people install ("Play App Signing").
You keep an upload key, which proves an upload is yours. Make it on your own
computer (keytool comes with Java and with Android Studio), and keep the file
and passwords somewhere safe: losing it means asking Google to reset it.

```sh
keytool -genkeypair -v -keystore sendoff-upload.jks -alias upload \
  -keyalg RSA -keysize 2048 -validity 10000
base64 -i sendoff-upload.jks | pbcopy        # macOS; on Linux: base64 -w0 sendoff-upload.jks
```

On Windows, in PowerShell (keytool is in Android Studio's
`C:\Program Files\Android\Android Studio\jbr\bin\` if Java is not installed):

```powershell
keytool -genkeypair -v -keystore sendoff-upload.jks -alias upload -keyalg RSA -keysize 2048 -validity 10000
[Convert]::ToBase64String([IO.File]::ReadAllBytes("$PWD\sendoff-upload.jks")) | Set-Clipboard
```

A current keytool makes a PKCS12 keystore, which has one password for the
store and the key: it asks once, and both password secrets below get it.

Then in GitHub, Settings, Secrets and variables, Actions, add:

| Secret | Value |
|---|---|
| `ANDROID_KEYSTORE_B64` | the base64 text |
| `ANDROID_KEYSTORE_PASSWORD` | the keystore password |
| `ANDROID_KEY_ALIAS` | `upload` |
| `ANDROID_KEY_PASSWORD` | the key password |

Never commit the `.jks`: `.gitignore` refuses it, and the repository is public.

## A build

Actions, **Android app**, Run workflow, with the version people will see
(1.0 to start). It builds `app-release.aab`, signed with the upload key, and
keeps it on the run for 7 days. Download it from the run's Artifacts and
upload it in the Play Console. Its summary shows the upload key's SHA-256.

## One time: full screen, without Chrome's address bar

Chrome only drops its address bar once the site says the app is its own, in
`/.well-known/assetlinks.json`, listing the SHA-256 of the key that signs the
installed app. With Play App Signing that is Play's key: Play Console, the app,
Test and release, App integrity (or Setup, App signing), "App signing key
certificate", SHA-256. Add the upload key's too, so a build you sideload to
test also opens full screen. Until the file is there the app works, with the
address bar showing.

## The first Play release

1. Play Console: Create app, name SendOff, app, free.
2. App content: privacy policy `https://sendoff.run/privacy`, data safety
   (what privacy.html lists), account deletion `https://sendoff.run/data-deletion`
   (it can be done in the app too: Account, Delete account), ads: none.
3. Store listing: short and full description, icon (512 px:
   `brand/icon-512.png`), feature graphic (1024 x 500), phone screenshots.
4. Testing: Play asks a new personal developer account for a closed test with
   at least 12 testers for 14 days before production. Upload the first `.aab`
   to a closed testing track.

## Building here

```sh
cd android
echo "sdk.dir=/path/to/android-sdk" > local.properties   # or set ANDROID_HOME
./gradlew bundleRelease       # unsigned unless the ANDROID_KEY* variables are set
./gradlew assembleDebug       # an APK to sideload
```
