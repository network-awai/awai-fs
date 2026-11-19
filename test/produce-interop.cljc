(ns produce-interop
  (:require [awai.wnfs.blocks :as b]
            [awai.wnfs.private-tree :as tree]
            ["node:fs" :as fs]))
;; One-shot synthetic fixture exporter; never use an owner key or live volume.
(let [[root output] *command-line-args*
      fixture (js->clj (js/JSON.parse (fs/readFileSync "test/corpus/ratchets-rust.json" "utf8")) :keywordize-keys true)
      store (b/disk-store root)
      sealed (tree/seal-tree store (:setup fixture)
                            {["資料" "hello.txt"] (tree/byte-source (vec (js/Buffer.from "WNFS CLJC interoperability\u0000\u00ff" "latin1")))} 0)]
  (fs/writeFileSync output (js/JSON.stringify #js {:forest (.toString (:forest sealed))
                                                 :access (tree/access-json (:access sealed))}) #js {:mode 384 :flag "wx"})
  (println "synthetic fixture ready"))
