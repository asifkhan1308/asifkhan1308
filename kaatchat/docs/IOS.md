# Kaatchat on iPhone and iPad

There are two ways to run Kaatchat on iOS. The first works today; the second is a native App Store wrapper around the same web build.

## 1. Home-screen web app (works now)

1. On the iPhone or iPad, open the editor in **Safari**: `https://<your-site>/editor/` (or `/studio`).
2. Tap **Share** → **Add to Home Screen**.

Kaatchat then opens full-screen with its own icon. The build includes what iOS needs for this: `apple-mobile-web-app-capable`, `apple-touch-icon` (`public/icon-180.png`), PNG manifest icons, `viewport-fit=cover` and safe-area padding for the notch and home bar.

Limits: editing, transcripts and AI work. **Exporting** needs WebCodecs video encoding, which depends on the iOS version (iOS 17+ for H.264 in Safari). If it is missing, the export dialog says so; nothing fails silently.

## 2. Native iOS app with Capacitor (build on a Mac)

`capacitor.config.json` is already in this folder (app id `com.asifkhan.kaatchat`, web build from `dist/`). The native project is generated on a Mac; it is not committed.

Requirements: a Mac with Xcode 16+, CocoaPods, and an Apple Developer account (US$99/year) to install on devices or publish.

```bash
cd kaatchat
npm ci
npm install -D @capacitor/cli @capacitor/core @capacitor/ios
npm run build                      # web build → dist/
npx cap add ios                    # creates ios/ (once)
npx cap sync ios                   # copies dist/ into the iOS project
npx cap open ios                   # opens Xcode
```

In Xcode:

1. Select the **App** target → **Signing & Capabilities** → pick your Team.
2. Set the version and build number.
3. Choose a device or **Any iOS Device**, then **Product → Archive** → **Distribute App** (TestFlight / App Store).

After every web change: `npm run build && npx cap sync ios`, then build again in Xcode.

Notes:
- The app runs the same code as the website. Supabase sign-in needs the custom URL scheme or Universal Link added to Supabase → Authentication → URL Configuration before email links open the app.
- Encoding uses WebCodecs inside WKWebView, the same as Safari on that iOS version.
