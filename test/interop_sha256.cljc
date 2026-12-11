(ns interop-sha256
  "AWAI-3394 local oracle helper (not part of `pnpm test`): exchange a synthetic private tree with upstream rs-wnfs
  using SHA-256 or BLAKE3 block CIDs. Synthetic fixture only; no owner key, no live volume.
    read  <root> <record.json>            -> prints {bytes, sha256} of resolved [資料 big.bin] via the lazy reader
    write <root> <record-out.json> <blake3|sha256>  -> writes the same 600000-byte pattern file, record = {forest, access}"
  (:require [awai.wnfs.blocks :as b]
            [awai.wnfs.wire :as wire]
            [awai.wnfs.private-tree :as tree]
            [awai.wnfs.private-node :as pn]
            [awai.wnfs.model :as m]
            ["multiformats/cid" :refer [CID]]
            ["node:fs" :as fs]
            ["node:crypto" :as crypto]))
(let [[mode root record hash] *command-line-args*]
  (case mode
    "read"
    (let [rec (js/JSON.parse (fs/readFileSync record "utf8"))
          store (b/disk-store root)
          forest (wire/open-forest store (.parse CID (.-forest rec)))
          node (pn/resolve-node store forest (tree/load-access (.-access rec)) ["資料" "big.bin"])
          h (.createHash crypto "sha256") total (atom 0)]
      (pn/stream-file store forest node (fn [part] (.update h (if (m/u8? part) part (js/Uint8Array.from part))) (swap! total + (m/blen part))))
      (println (js/JSON.stringify #js {:bytes @total :sha256 (.digest h "hex")})))
    "write"
    (let [fixture (js->clj (js/JSON.parse (fs/readFileSync "test/corpus/ratchets-rust.json" "utf8")) :keywordize-keys true)
          store (b/disk-store root {:cid-hash (if (= hash "sha256") :sha256 :blake3)})
          data (let [a (js/Uint8Array. 600000)] (dotimes [i 600000] (aset a i (mod i 251))) a)
          sealed (tree/seal-tree store (:setup fixture) {["資料" "big.bin"] (tree/u8-source data)} 0)]
      (fs/writeFileSync record (js/JSON.stringify #js {:forest (.toString (:forest sealed))
                                                      :access (tree/access-json (:access sealed))}) #js {:mode 384 :flag "wx"})
      (println (js/JSON.stringify #js {:forest (.toString (:forest sealed)) :sha256 (.digest (.update (.createHash crypto "sha256") data) "hex")})))))
