#!/usr/bin/env node
// Builds .agent-output/finder/AwaiFSFinder.app. Unsigned, unless given a signing identity and its team:
//   node macos/finder/build.mts [<identity> <team>]
// Signing needs the owner's approval, and so does registering (AWAI-4402). This script never registers.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export interface FinderBuildOptions {
  help: boolean;
  dryRun: boolean;
  identity: string;
  team: string;
}

export interface FinderBuildPlan {
  repoRoot: string;
  bundleId: string;
  appPath: string;
  extPath: string;
  team: string;
  signed: boolean;
  swiftCommands: string[][];
  plistFiles: Record<string, string>;
  lintCommand: string[];
  codesignCommands: string[][];
}

export function usage(): string {
  return [
    "Usage: node macos/finder/build.mts [--dry-run] [--help] [<identity> [<team>]]",
    "",
    "Builds .agent-output/finder/AwaiFSFinder.app (unsigned unless <identity> is given).",
    "Never registers the File Provider extension.",
    "",
    "Options:",
    "  --dry-run    Validate arguments and print the build plan without running xcrun/codesign",
    "  -h, --help   Show this help text",
  ].join("\n");
}

export function parseFinderBuildArgs(argv: readonly string[]): FinderBuildOptions {
  let help = false;
  let dryRun = false;
  const positional: string[] = [];

  for (const arg of argv) {
    if (arg === "-h" || arg === "--help") {
      help = true;
    } else if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      positional.push(arg);
    }
  }

  if (positional.length > 2) {
    throw new Error("Expected at most 2 positional arguments: [<identity> [<team>]]");
  }

  const identity = positional[0] ?? "";
  const team = positional[1] ?? "UNSIGNED";
  return { help, dryRun, identity, team };
}

export function buildFinderPlan(opts: FinderBuildOptions): FinderBuildPlan {
  const repoRoot = resolve(import.meta.dirname, "../..");
  const bundleId = "network.awai.fs.finder";
  const appPath = ".agent-output/finder/AwaiFSFinder.app";
  const extPath = `${appPath}/Contents/PlugIns/Provider.appex`;
  const appEntitlementsPath = ".agent-output/finder/app.entitlements";
  const providerEntitlementsPath = ".agent-output/finder/provider.entitlements";

  const swiftBase = [
    "xcrun",
    "swiftc",
    "-O",
    "-swift-version",
    "5",
    "-target",
    "arm64-apple-macos15.0",
    "-framework",
    "FileProvider",
  ];

  const swiftCommands: string[][] = [
    [...swiftBase, "-o", `${appPath}/Contents/MacOS/AwaiFSFinder`, "macos/finder/main.swift"],
    [
      ...swiftBase,
      "-application-extension",
      "-parse-as-library",
      "-module-name",
      "Provider",
      "-Xlinker",
      "-e",
      "-Xlinker",
      "_NSExtensionMain",
      "-o",
      `${extPath}/Contents/MacOS/Provider`,
      "macos/finder/Service.swift",
      "macos/finder/Provider.swift",
    ],
  ];

  const head = '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>';
  const common = [
    "<key>CFBundleInfoDictionaryVersion</key><string>6.0</string><key>CFBundleShortVersionString</key><string>0.1</string>",
    "<key>CFBundleVersion</key><string>1</string><key>LSMinimumSystemVersion</key><string>15.0</string>",
  ].join("\n");

  const appPlist = [
    `${head}${common}<key>CFBundleIdentifier</key><string>${bundleId}</string><key>CFBundleName</key><string>AwaiFS test</string>`,
    "<key>CFBundleExecutable</key><string>AwaiFSFinder</string><key>CFBundlePackageType</key><string>APPL</string><key>LSUIElement</key><true/></dict></plist>",
    "",
  ].join("\n");

  const extPlist = [
    `${head}${common}<key>CFBundleIdentifier</key><string>${bundleId}.provider</string><key>CFBundleName</key><string>AwaiFS test</string>`,
    "<key>CFBundleExecutable</key><string>Provider</string><key>CFBundlePackageType</key><string>XPC!</string>",
    "<key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>",
    `<key>NSExtension</key><dict><key>NSExtensionFileProviderDocumentGroup</key><string>${opts.team}.${bundleId}</string>`,
    "<key>NSExtensionFileProviderSupportsEnumeration</key><true/>",
    "<key>NSExtensionPointIdentifier</key><string>com.apple.fileprovider-nonui</string>",
    "<key>NSExtensionPrincipalClass</key><string>Provider.Provider</string></dict></dict></plist>",
    "",
  ].join("\n");

  // The extension may read nothing outside its own container, and may open network connections (to the service).
  const appEntitlements = `${head}<key>com.apple.security.application-groups</key><array><string>${opts.team}.${bundleId}</string></array></dict></plist>\n`;
  const providerEntitlements = [
    `${head}<key>com.apple.security.app-sandbox</key><true/><key>com.apple.security.network.client</key><true/>`,
    `<key>com.apple.security.application-groups</key><array><string>${opts.team}.${bundleId}</string></array></dict></plist>`,
    "",
  ].join("\n");

  const plistFiles: Record<string, string> = {
    [`${appPath}/Contents/Info.plist`]: appPlist,
    [`${extPath}/Contents/Info.plist`]: extPlist,
    [appEntitlementsPath]: appEntitlements,
    [providerEntitlementsPath]: providerEntitlements,
  };

  const lintCommand = [
    "plutil",
    "-lint",
    "-s",
    `${appPath}/Contents/Info.plist`,
    `${extPath}/Contents/Info.plist`,
    appEntitlementsPath,
    providerEntitlementsPath,
  ];

  const codesignCommands: string[][] = opts.identity
    ? [
        [
          "codesign",
          "--force",
          "--options",
          "runtime",
          "--timestamp=none",
          "--entitlements",
          providerEntitlementsPath,
          "-s",
          opts.identity,
          extPath,
        ],
        [
          "codesign",
          "--force",
          "--options",
          "runtime",
          "--timestamp=none",
          "--entitlements",
          appEntitlementsPath,
          "-s",
          opts.identity,
          appPath,
        ],
        ["codesign", "--verify", "--deep", "--strict", appPath],
      ]
    : [];

  return {
    repoRoot,
    bundleId,
    appPath,
    extPath,
    team: opts.team,
    signed: opts.identity.length > 0,
    swiftCommands,
    plistFiles,
    lintCommand,
    codesignCommands,
  };
}

function runChecked(command: readonly string[], cwd: string): void {
  const [bin, ...args] = command;
  const result = spawnSync(bin, args, { cwd, stdio: "inherit" });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(`Command failed (${result.status ?? 1}): ${command.join(" ")}`);
  }
}

export function main(argv: readonly string[] = process.argv.slice(2)): number {
  let opts: FinderBuildOptions;
  try {
    opts = parseFinderBuildArgs(argv);
  } catch (err) {
    console.error(`macos/finder/build.mts: ${(err as Error).message}`);
    console.error(usage());
    return 2;
  }

  if (opts.help) {
    console.log(usage());
    return 0;
  }

  const plan = buildFinderPlan(opts);
  if (opts.dryRun) {
    console.log(
      JSON.stringify(
        {
          dryRun: true,
          bundleId: plan.bundleId,
          appPath: plan.appPath,
          extPath: plan.extPath,
          team: plan.team,
          signed: plan.signed,
          swiftCommands: plan.swiftCommands,
          plistPaths: Object.keys(plan.plistFiles),
          lintCommand: plan.lintCommand,
          codesignCommands: plan.codesignCommands,
        },
        null,
        2,
      ),
    );
    return 0;
  }

  if (process.platform !== "darwin") {
    console.error("macos/finder/build.mts: macOS (darwin) is required unless --dry-run is set");
    return 1;
  }

  const fullAppPath = join(plan.repoRoot, plan.appPath);
  if (existsSync(fullAppPath)) {
    rmSync(fullAppPath, { recursive: true, force: true });
  }
  mkdirSync(join(plan.repoRoot, plan.appPath, "Contents", "MacOS"), { recursive: true });
  mkdirSync(join(plan.repoRoot, plan.extPath, "Contents", "MacOS"), { recursive: true });

  for (const cmd of plan.swiftCommands) {
    runChecked(cmd, plan.repoRoot);
  }
  for (const [relPath, content] of Object.entries(plan.plistFiles)) {
    writeFileSync(join(plan.repoRoot, relPath), content, "utf8");
  }
  runChecked(plan.lintCommand, plan.repoRoot);
  for (const cmd of plan.codesignCommands) {
    runChecked(cmd, plan.repoRoot);
  }

  console.log(plan.appPath);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main());
}
