(ns e2e
  "AWAI-3369/3378: end-to-end seal / read of one large file through the streaming APIs.
  stage `seal`: file-source -> seal-tree -> disk-store.  stage `read`: load forest -> resolve -> stream-file -> SHA-256.
  Run each stage as its own process so /usr/bin/time -l gives that stage's peak RSS."
  (:require [awai.wnfs.blocks :as b]
            [awai.wnfs.wire :as wire]
            [awai.wnfs.private-tree :as tree]
            [awai.wnfs.private-node :as pn]
            [awai.wnfs.model :as m]
            ["multiformats/cid" :refer [CID]]
            ["node:fs" :as fs]
            ["node:crypto" :as crypto]))
(def args (vec *command-line-args*))
(let [[stage source store-dir state-file] args
      store (b/disk-store store-dir {:cid-hash (if (= "sha256" (aget js/process.env "CID_HASH")) :sha256 :blake3)})
      setup (:setup (js->clj (js/JSON.parse (fs/readFileSync "test/corpus/ratchets-rust.json" "utf8")) :keywordize-keys true))
      t0 (js/Date.now)]
  (case stage
    "seal"
    (let [src (tree/file-source source)
          sealed (tree/seal-tree store setup {["big.bin"] src} 0)]
      ((:close src))
      (fs/writeFileSync state-file (js/JSON.stringify #js {:forest (.toString (:forest sealed)) :access (tree/access-json (:access sealed))}))
      (println (str "seal-ms " (- (js/Date.now) t0) " size " (:size src))))
    "read"
    (let [st (js/JSON.parse (fs/readFileSync state-file "utf8"))
          forest-cid (.parse CID (.-forest st))
          access (tree/load-access (.-access st))
          forest (if (= "1" (aget js/process.env "LAZY")) (wire/open-forest store forest-cid) (wire/load-forest store forest-cid))
          node (pn/resolve-node store forest access ["big.bin"])
          hash (.createHash crypto "sha256") total (atom 0)]
      (pn/stream-file store forest node (fn [part] (.update hash part) (swap! total + (m/blen part))))
      (println (str "read-ms " (- (js/Date.now) t0) " bytes " @total " sha256 " (.digest hash "hex"))))))
