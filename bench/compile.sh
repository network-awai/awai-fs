#!/bin/sh
# Builds .agent-output/compiled/graph.js. Needs the clojure CLI (JVM).
mkdir -p .agent-output/compiled && printf '{"type":"module"}\n' > .agent-output/compiled/package.json
exec clojure -Sdeps '{:paths ["src" "bench"] :deps {thheller/shadow-cljs {:mvn/version "3.5.13"}}}' \
  -M -m shadow.cljs.devtools.cli release graph
