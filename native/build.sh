#!/bin/sh
# Builds native/awaifs.kotoba. AMU is a checkout of kotoba-lang/amu; OUT is the program to make.
set -eu
: "${AMU:?}" "${OUT:?}"
"$AMU/bin/amu" compile "$(dirname "$0")/awaifs.kotoba" --runtime-profile amu-program-metal -o "$OUT"
