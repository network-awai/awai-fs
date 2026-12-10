#!/bin/sh
# AWAI-4395: run one case N times. usage: bench/profile-runs.sh <store-kind> <runs> <out.jsonl> file <bytes> | small <count> <bytes-each>
# Stops when less than 50 GiB is free. Stores are deleted after each run.
set -eu
kind=$1 runs=$2 out=$3 source=$4 x=$5 y=${6:-}
work=.agent-output/profile-$$; mkdir -p "$work" "$(dirname "$out")"
trap 'rm -rf "$work"' EXIT
nbb() { node node_modules/nbb/cli.js -cp src:bench bench/profile.cljs "$@"; }
if [ "$source" = file ]; then nbb gen "$work/source" "$x"; x=$work/source; fi
i=0
while [ "$i" -lt "$runs" ]; do
  i=$((i + 1))
  free=$(df -Pk . | awk 'NR==2 { print int($4 / 1048576) }')
  [ "$free" -gt 50 ] || { echo "stopped: ${free} GiB free" >&2; exit 3; }
  nbb seal "$kind" "$work/store" "$work/state.json" "$source" "$x" $y >>"$out"
  [ -f "$work/state.json" ] || exit 0   # refused by an admission bound
  nbb read "$kind" "$work/store" "$work/state.json" >>"$out"
  rm -rf "$work/store" "$work/state.json"
done
