(ns awai.wnfs.sha256-test
  "AWAI-3394: opt-in SHA-256 block CIDs. HAMT label hashing and key derivation stay BLAKE3."
  (:require [cljs.test :refer [deftest is]]
            [awai.wnfs.model :as m]
            [awai.wnfs.blocks :as b]
            [awai.wnfs.wire :as wire]
            [awai.wnfs.pack :as pack]
            [awai.wnfs.private-tree :as tree]
            [awai.wnfs.private-node :as pn]
            [awai.wnfs.model-test :refer [refused?]]
            ["multiformats/cid" :refer [CID]]
            ["node:fs" :as fs]
            ["node:path" :as path]
            ["node:crypto" :as crypto]))

(defn mhcode [cid] (.-code (.-multihash cid)))
(defn setup [] (:setup (js->clj (js/JSON.parse (fs/readFileSync "test/corpus/ratchets-rust.json" "utf8")) :keywordize-keys true)))
(defn tmp [] (let [base (path/resolve "../../.agent-output/wnfs-sha256-tests")] (fs/mkdirSync base #js {:recursive true}) (fs/mkdtempSync (path/join base "case-"))))
(defn sha [u8] (.digest (.update (.createHash crypto "sha256") u8) "hex"))
(defn read-all [store forest access path]
  (let [h (.createHash crypto "sha256")]
    (pn/stream-file store forest (pn/resolve-node store forest access path)
                    (fn [part] (.update h (if (m/u8? part) part (js/Uint8Array.from part)))))
    (.digest h "hex")))

(deftest cid-of-selects-the-multihash
  (let [data (js/Uint8Array.from (crypto/randomBytes 5000))
        s (b/cid-of 85 data :sha256) b3 (b/cid-of 85 data :blake3) dflt (b/cid-of 85 data)]
    (is (= 18 (mhcode s)))
    (is (= 30 (mhcode b3)))
    ;; default is SHA-256 (owner decision 2026-11-18, AWAI-3394)
    (is (= 18 (mhcode dflt)))
    (is (= (.toString s) (.toString dflt)))
    (is (= (sha data) (.toString (js/Buffer.from (.-digest (.-multihash s))) "hex")))
    (is (not= (.toString s) (.toString b3)))
    (is (= (.toString s) (.toString (b/cid-of 85 (vec data) :sha256))))
    (is (refused? #(b/cid-of 85 data :md5)))
    (is (identical? data (b/verify-block s data)))
    (is (identical? data (b/verify-block b3 data)))
    (is (refused? #(b/verify-block s (js/Uint8Array.from [1 2 3]))))))

(deftest sha256-tree-roundtrips-eager-lazy-and-through-a-pack
  (let [root (tmp) loose (path/join root "loose")
        store (b/disk-store loose)
        data (js/Uint8Array.from (crypto/randomBytes 700000))
        sealed (tree/seal-tree store (setup) {["d" "a.bin"] (tree/u8-source data) ["b.txt"] (tree/byte-source [1 2 3])} 0)
        cids (mapv #(.parse CID %) (fs/readdirSync loose))
        expected (sha data)]
    (is (every? #(= 18 (mhcode %)) cids))
    (is (= 18 (mhcode (:forest sealed))))
    (is (= expected (read-all store (wire/load-forest store (:forest sealed)) (:access sealed) ["d" "a.bin"])))
    (is (= expected (read-all store (wire/open-forest store (:forest sealed)) (:access sealed) ["d" "a.bin"])))
    (let [target (path/join root "p.car")]
      (pack/write-pack! store cids (:forest sealed) target)
      (fs/rmSync loose #js {:recursive true})
      (let [packed (pack/open-pack target (:forest sealed))]
        (try (is (= expected (read-all packed (wire/open-forest packed (:forest sealed)) (:access sealed) ["d" "a.bin"])))
             (finally ((:close packed))))))))

(deftest one-store-reads-blake3-and-sha256-trees-side-by-side
  (let [root (tmp) dir (path/join root "loose")
        old-store (b/disk-store dir {:cid-hash :blake3}) new-store (b/disk-store dir)
        d1 (js/Uint8Array.from (crypto/randomBytes 300000)) d2 (js/Uint8Array.from (crypto/randomBytes 300000))
        s1 (tree/seal-tree old-store (setup) {["x"] (tree/u8-source d1)} 0)
        s2 (tree/seal-tree new-store (setup) {["y"] (tree/u8-source d2)} 0)]
    (is (= 30 (mhcode (:forest s1))))
    (is (= 18 (mhcode (:forest s2))))
    (is (= (sha d1) (read-all new-store (wire/open-forest new-store (:forest s1)) (:access s1) ["x"])))
    (is (= (sha d2) (read-all old-store (wire/open-forest old-store (:forest s2)) (:access s2) ["y"])))))

(deftest tampered-sha256-block-is-refused
  (let [root (tmp) loose (path/join root "loose")
        store (b/disk-store loose)
        data (js/Uint8Array.from (crypto/randomBytes 400000))
        sealed (tree/seal-tree store (setup) {["f"] (tree/u8-source data)} 0)
        forest (wire/load-forest store (:forest sealed))
        victim (first (filter #(> (.-size (fs/statSync (path/join loose %))) 200000) (fs/readdirSync loose)))
        file (path/join loose victim) bytes (fs/readFileSync file)]
    (aset bytes 100 (bit-xor 1 (aget bytes 100)))
    (fs/writeFileSync file bytes)
    (is (refused? #(read-all store forest (:access sealed) ["f"])))))

(deftest explicit-blake3-store-still-writes-blake3
  (let [root (tmp) loose (path/join root "loose")
        store (b/disk-store loose {:cid-hash :blake3})
        sealed (tree/seal-tree store (setup) {["f"] (tree/u8-source (js/Uint8Array.from (crypto/randomBytes 300000)))} 0)]
    (is (= 30 (mhcode (:forest sealed))))
    (is (every? #(= 30 (mhcode (.parse CID %))) (fs/readdirSync loose)))))
