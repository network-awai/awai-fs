(ns readback
  (:require [awai.wnfs.blocks :as b]
            [awai.wnfs.wire :as w]
            [awai.wnfs.forest :as f]
            [awai.wnfs.model :as m]
            [awai.wnfs.otehon :as host]
            ["multiformats/cid" :refer [CID]]
            ["node:fs" :as fs]
            ["node:crypto" :as crypto]))
;; Synthetic fixture only, no production keys or implicit owner identity.
(let [[root cid-string] *command-line-args*
      key (vec (range 32))
      store (b/disk-store root)
      forest (w/load-forest store (.parse CID cid-string))
      shape {:block-size m/max-plaintext-block :block-count 2}
      hash (crypto/createHash "sha256")]
  (doseq [i (range 2)]
    (let [label (assoc (vec (repeat 256 0)) 255 (inc i))
          cids (f/lookup host/hash-label (:tree forest) label)]
      (when-not (= 1 (count cids)) (m/reject :missing-content-block))
      (.update hash (b/u8 (m/open-external host/provider key
                          ((:get store) (.decode CID (b/u8 (first cids)))) shape i)))))
  (println (.digest hash "hex")))
