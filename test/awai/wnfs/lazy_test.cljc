(ns awai.wnfs.lazy-test
  "AWAI-3378: lazy forest reader and the raised resource bounds."
  (:require [cljs.test :refer [deftest is]]
            [awai.wnfs.model :as m]
            [awai.wnfs.otehon :as host]
            [awai.wnfs.blocks :as b]
            [awai.wnfs.forest :as f]
            [awai.wnfs.wire :as wire]
            [awai.wnfs.private-tree :as tree]
            [awai.wnfs.private-node :as pn]
            [awai.wnfs.model-test :refer [refused?]]
            ["node:fs" :as fs]
            ["node:path" :as path]
            ["node:crypto" :as crypto]))

(def modulus (vec (repeat 256 255)))
(defn rnd [n] (vec (crypto/randomBytes n)))
(defn mem-store []
  (let [m (atom {})]
    {:blocks m
     :put (fn [codec bytes] (let [cid (b/cid-of codec bytes)] (swap! m assoc (.toString cid) (vec bytes)) cid))
     :get (fn [cid] (b/verify-block cid (or (get @m (.toString cid)) (m/reject :missing-block))))}))
(defn name-for [] (let [v (rnd 256)] (assoc v 0 (min 254 (first v)))))
(defn cid-vec [] (vec (.-bytes (b/cid-of 85 (rnd 16)))))

(deftest forest-above-the-eager-bound-is-read-lazily
  (let [n 10500 store (mem-store)
        records (vec (for [_ (range n)] [(name-for) [(cid-vec)]]))
        root (wire/store-forest store modulus (name-for) records)
        lazy (wire/open-forest store root)
        sample (take 150 (shuffle records))]
    (is (> (count records) 10000))
    ;; the eager loader keeps its 10000 bound; the lazy reader has none
    (is (refused? #(wire/load-forest store root)))
    (is (every? (fn [[name cids]] (= cids ((:lookup lazy) name))) sample))
    (is (every? (fn [[name _]] (= name (:name ((:lookup-hash lazy) (host/hash-label name))))) sample))
    (is (nil? ((:lookup lazy) (name-for))))
    ;; corrupting every non-root block must make a path through it refuse, never return wrong data
    (let [root-key (.toString root)
          before @(:blocks store)]
      (doseq [[k bytes] before]
        (when (not= k root-key) (swap! (:blocks store) assoc k (assoc bytes 5 (bit-xor 1 (nth bytes 5))))))
      (is (some (fn [[name _]] (refused? #((:lookup (wire/open-forest store root)) name))) sample)))))

(deftest lazy-and-eager-readers-agree-on-a-small-tree
  (let [base (path/resolve "../../.agent-output/wnfs-lazy-tests")
        _ (fs/mkdirSync base #js {:recursive true})
        root (fs/mkdtempSync (path/join base "case-"))
        store (b/disk-store (path/join root "loose"))
        setup (:setup (js->clj (js/JSON.parse (fs/readFileSync "test/corpus/ratchets-rust.json" "utf8")) :keywordize-keys true))
        data (js/Uint8Array.from (crypto/randomBytes 700000))
        sealed (tree/seal-tree store setup {["d" "a.bin"] (tree/u8-source data) ["b.txt"] (tree/byte-source [1 2 3])} 0)
        read (fn [forest path]
               (let [h (.createHash crypto "sha256")]
                 (pn/stream-file store forest (pn/resolve-node store forest (:access sealed) path)
                                 (fn [part] (.update h (if (m/u8? part) part (js/Uint8Array.from part)))))
                 (.digest h "hex")))
        eager (wire/load-forest store (:forest sealed))
        lazy (wire/open-forest store (:forest sealed))]
    (is (:lazy lazy))
    (is (= (read eager ["d" "a.bin"]) (read lazy ["d" "a.bin"])))
    (is (= (read eager ["b.txt"]) (read lazy ["b.txt"])))
    (is (= (.digest (.update (.createHash crypto "sha256") data) "hex") (read lazy ["d" "a.bin"])))))

(deftest file-and-forest-bounds
  (is (= 65536 m/max-file-blocks))
  (is (= 100000 m/max-forest-records))
  (let [store (mem-store)
        setup (:setup (js->clj (js/JSON.parse (fs/readFileSync "test/corpus/ratchets-rust.json" "utf8")) :keywordize-keys true))
        too-big {:size (inc (* m/max-file-blocks m/max-plaintext-block)) :read-block (fn [_] (m/reject :must-not-read))}]
    (is (refused? #(tree/seal-tree store setup {["x"] too-big} 0))))
  (is (refused? #(f/build host/hash-label modulus (vec (repeat (inc m/max-forest-records) [(name-for) [(cid-vec)]]))))))
