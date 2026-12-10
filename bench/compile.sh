#!/bin/sh
# Builds .agent-output/compiled/graph.cjs. Needs the clojure CLI (JVM), and libraries installed flat:
# pnpm install --ignore-scripts --lockfile=false --node-linker=hoisted
exec clojure -Sdeps '{:paths ["src" "bench"] :deps {thheller/shadow-cljs {:mvn/version "3.5.13"}}}' \
  -M -m shadow.cljs.devtools.cli release graph
