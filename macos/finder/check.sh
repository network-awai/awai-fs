#!/bin/sh
# Checks the extension's code against a synthetic drive. Nothing is signed or registered.
set -e
cd "$(dirname "$0")/../.."
work=$(mktemp -d)
trap 'kill $server 2>/dev/null; rm -r "$work"' EXIT
mkdir "$work/program"; cp macos/finder/checks.swift "$work/program/main.swift"
xcrun swiftc -swift-version 5 -target arm64-apple-macos15.0 -framework FileProvider -o "$work/checks" macos/finder/Service.swift "$work/program/main.swift"
python3 -I - "$work/source" <<'PY'
import os, sys
for i in range(1200):
    d = os.path.join(sys.argv[1], 'flat' if i < 700 else 'd%d/e' % (i % 5)); os.makedirs(d, exist_ok=True)
    open(os.path.join(d, 'f%d' % i), 'wb').write(os.urandom(i % 700))
d = sys.argv[1]
open(d + '/big.bin', 'wb').write(os.urandom(1000000)); open(d + '/empty', 'wb'); open(d + '/日本語.txt', 'w').write('こんにちは')
open(d + '/d1.txt', 'w').write('beside d1'); open(d + '/a b?c&d', 'w').write('x')
PY
node node_modules/nbb/cli.js -cp src:bench bench/graph.cljs save-dir "$work/drive" "$work/source"
(umask 077; printf '\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t' > "$work/key") # the benchmark's key
node node_modules/nbb/cli.js -cp src macos/finder/service.cljs "$work/drive" "$work/key" "$work/state" & server=$!
until [ -s "$work/state" ]; do sleep 0.2; done
"$work/checks" "$work/state" "$work/source"
