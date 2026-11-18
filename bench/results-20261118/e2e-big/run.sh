#!/bin/sh
cd /Users/junkawasaki/github/wt/claude/awai-3378-w1-lazy/otehon/wnfs-cljc
E=/Users/junkawasaki/github/wt/claude/awai-3378-w1-lazy/otehon/wnfs-cljc/.agent-output/e2e-big
for g in 2 4; do
  /usr/bin/time -l npx nbb -cp src:bench bench/e2e.cljs seal $E/src$g.bin $E/store$g $E/state$g.json > $E/seal$g.out 2> $E/seal$g.time
  LAZY=1 /usr/bin/time -l npx nbb -cp src:bench bench/e2e.cljs read x $E/store$g $E/state$g.json > $E/read$g.out 2> $E/read$g.time
  rm -rf $E/store$g
done
echo finished > $E/done
