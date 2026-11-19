#!/bin/sh
cd /Users/junkawasaki/github/wt/claude/awai-3394-sha256/otehon/wnfs-cljc
E=/Users/junkawasaki/github/wt/claude/awai-3394-sha256/otehon/wnfs-cljc/.agent-output/e2e-sha
CID_HASH=sha256 /usr/bin/time -l npx nbb -cp src:bench bench/e2e.cljs seal $E/src.bin $E/store $E/state.json > $E/seal.out 2> $E/seal.time
CID_HASH=sha256 LAZY=1 /usr/bin/time -l npx nbb -cp src:bench bench/e2e.cljs read x $E/store $E/state.json > $E/read.out 2> $E/read.time
echo finished > $E/done
