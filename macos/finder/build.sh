#!/bin/sh
# Builds .agent-output/finder/AwaiFSFinder.app. Unsigned, unless given a signing identity and its team:
#   macos/finder/build.sh [<identity> <team>]
# Signing needs the owner's approval, and so does registering (AWAI-4402). This script never registers.
set -e
cd "$(dirname "$0")/../.."
identity=$1 team=${2:-UNSIGNED}
id=network.awai.fs.finder
app=.agent-output/finder/AwaiFSFinder.app
ext=$app/Contents/PlugIns/Provider.appex
[ ! -e "$app" ] || rm -r "$app"
mkdir -p $app/Contents/MacOS $ext/Contents/MacOS
swift="xcrun swiftc -O -swift-version 5 -target arm64-apple-macos15.0 -framework FileProvider"
$swift -o $app/Contents/MacOS/AwaiFSFinder macos/finder/main.swift
$swift -application-extension -parse-as-library -module-name Provider -Xlinker -e -Xlinker _NSExtensionMain \
  -o $ext/Contents/MacOS/Provider macos/finder/Service.swift macos/finder/Provider.swift

common="<key>CFBundleInfoDictionaryVersion</key><string>6.0</string><key>CFBundleShortVersionString</key><string>0.1</string>
<key>CFBundleVersion</key><string>1</string><key>LSMinimumSystemVersion</key><string>15.0</string>"
head='<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>'
cat > $app/Contents/Info.plist <<PLIST
$head$common<key>CFBundleIdentifier</key><string>$id</string><key>CFBundleName</key><string>AwaiFS test</string>
<key>CFBundleExecutable</key><string>AwaiFSFinder</string><key>CFBundlePackageType</key><string>APPL</string><key>LSUIElement</key><true/></dict></plist>
PLIST
cat > $ext/Contents/Info.plist <<PLIST
$head$common<key>CFBundleIdentifier</key><string>$id.provider</string><key>CFBundleName</key><string>AwaiFS test</string>
<key>CFBundleExecutable</key><string>Provider</string><key>CFBundlePackageType</key><string>XPC!</string>
<key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
<key>NSExtension</key><dict><key>NSExtensionFileProviderDocumentGroup</key><string>$team.$id</string>
<key>NSExtensionFileProviderSupportsEnumeration</key><true/>
<key>NSExtensionPointIdentifier</key><string>com.apple.fileprovider-nonui</string>
<key>NSExtensionPrincipalClass</key><string>Provider.Provider</string></dict></dict></plist>
PLIST
# The extension may read nothing outside its own container, and may open network connections (to the service).
cat > .agent-output/finder/app.entitlements <<PLIST
$head<key>com.apple.security.application-groups</key><array><string>$team.$id</string></array></dict></plist>
PLIST
cat > .agent-output/finder/provider.entitlements <<PLIST
$head<key>com.apple.security.app-sandbox</key><true/><key>com.apple.security.network.client</key><true/>
<key>com.apple.security.application-groups</key><array><string>$team.$id</string></array></dict></plist>
PLIST
plutil -lint -s $app/Contents/Info.plist $ext/Contents/Info.plist .agent-output/finder/*.entitlements
if [ -n "$identity" ]; then
  codesign --force --options runtime --timestamp=none --entitlements .agent-output/finder/provider.entitlements -s "$identity" $ext
  codesign --force --options runtime --timestamp=none --entitlements .agent-output/finder/app.entitlements -s "$identity" $app
  codesign --verify --deep --strict $app
fi
echo "$app"
