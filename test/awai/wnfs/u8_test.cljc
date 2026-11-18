(ns awai.wnfs.u8-test
  "Uint8Array payload paths must produce the same bytes as the vector paths."
  (:require [cljs.test :refer [deftest is]]
            [awai.wnfs.model :as m]
            [awai.wnfs.otehon :as host]
            [awai.wnfs.blocks :as b]
            [awai.wnfs.wire :as wire]
            [awai.wnfs.private-tree :as tree]
            [awai.wnfs.private-node :as pn]
            [awai.wnfs.model-test :refer [refused?]]
            ["node:fs" :as fs]
            ["node:path" :as path]
            ["node:crypto" :as crypto]))

(def shape {:block-size 262104 :block-count 3})
(defn patterned [n] (let [a (js/Uint8Array. n)] (dotimes [i n] (aset a i (mod (* 31 i) 251))) a))

(deftest seal-and-open-match-between-vector-and-typed-array
  (let [key (vec (range 32)) nonce (vec (range 24)) plain-u8 (patterned 1000) plain-vec (vec plain-u8)
        sealed-vec (m/seal-external host/provider key nonce plain-vec shape 2)
        sealed-u8 (m/seal-external host/provider key nonce plain-u8 shape 2)]
    (is (m/u8? sealed-u8))
    (is (vector? sealed-vec))
    (is (= sealed-vec (vec sealed-u8)))
    (is (= plain-vec (vec (m/open-external host/provider key sealed-u8 shape 2))))
    (is (= plain-vec (m/open-external host/provider key sealed-vec shape 2)))
    (let [bad (js/Uint8Array.from sealed-u8)]
      (aset bad 30 (bit-xor 1 (aget bad 30)))
      (is (refused? #(m/open-external host/provider key bad shape 2))))))

(deftest cid-and-verification-match
  (let [u (patterned 5000) v (vec u)]
    (is (= (.toString (b/cid-of 85 v)) (.toString (b/cid-of 85 u))))
    (is (identical? u (b/verify-block (b/cid-of 85 u) u)))
    (is (refused? #(b/verify-block (b/cid-of 85 v) (js/Uint8Array.from [1 2 3]))))
    (is (b/bytes= u v))
    (is (not (b/bytes= u (assoc v 4 0))))
    (is (refused? #(b/cid-of 85 (js/Uint8Array. 262145))))))

(defn- roundtrip [make-source size]
  (let [base (path/resolve "../../.agent-output/wnfs-u8-tests")
        _ (fs/mkdirSync base #js {:recursive true})
        root (fs/mkdtempSync (path/join base "case-"))
        store (b/disk-store (path/join root "loose"))
        setup (:setup (js->clj (js/JSON.parse (fs/readFileSync "test/corpus/ratchets-rust.json" "utf8")) :keywordize-keys true))
        source (make-source root)
        sealed (tree/seal-tree store setup {["big.bin"] source} 0)
        forest (wire/load-forest store (:forest sealed))
        node (pn/resolve-node store forest (:access sealed) ["big.bin"])
        hash (.createHash crypto "sha256") total (atom 0)]
    (pn/stream-file store forest node (fn [part] (.update hash (if (m/u8? part) part (js/Uint8Array.from part))) (swap! total + (m/blen part))))
    (when-let [close (:close source)] (close))
    {:sha (.digest hash "hex") :total @total :size size}))

(deftest multi-block-file-roundtrips-from-typed-array-and-file-sources
  (let [size (+ (* 2 262104) 12345) data (patterned size)
        expected (.digest (.update (.createHash crypto "sha256") data) "hex")
        from-u8 (roundtrip (fn [_] (tree/u8-source data)) size)
        from-file (roundtrip (fn [root] (let [f (path/join root "src.bin")] (fs/writeFileSync f data) (tree/file-source f))) size)]
    (is (= expected (:sha from-u8)))
    (is (= size (:total from-u8)))
    (is (= expected (:sha from-file)))
    (is (= size (:total from-file)))))

(deftest file-source-refuses-non-regular-files-and-short-reads
  (let [base (path/resolve "../../.agent-output/wnfs-u8-tests")
        _ (fs/mkdirSync base #js {:recursive true})
        root (fs/mkdtempSync (path/join base "src-"))
        f (path/join root "short.bin")]
    (fs/writeFileSync f (patterned 20000))
    (is (refused? #(tree/file-source root)))
    (let [source (tree/file-source f)]
      (fs/truncateSync f 10)
      (is (refused? #((:read-block source) 0)))
      ((:close source)))))

(deftest inline-content-from-typed-array-matches-vector
  (let [data (patterned 500)
        a (roundtrip (fn [_] (tree/u8-source data)) 500)
        b (roundtrip (fn [_] (tree/byte-source (vec data))) 500)]
    (is (= (:sha a) (:sha b)))))
