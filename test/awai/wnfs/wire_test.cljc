(ns awai.wnfs.wire-test
  (:require [cljs.test :refer [deftest is]]
            [awai.wnfs.wire :as wire]
            [awai.wnfs.model :as m]
            [awai.wnfs.blocks :as b]
            [awai.wnfs.forest :as f]
            [awai.wnfs.otehon :as host]
            [awai.wnfs.forest-test :refer [modulus name-of]]
            [awai.wnfs.model-test :refer [refused?]]
            ["multiformats/cid" :refer [CID]]
            ["node:fs" :as fs]
            ["node:path" :as path]
            ["node:crypto" :as crypto]
            ["node:child_process" :as child]))
(def corpus (js->clj (js/JSON.parse (fs/readFileSync "test/corpus/hamt-rust.json" "utf8"))))
(def records (mapv (fn [n] [(name-of n) [(vec (.-bytes (b/cid-of 85 [n] :blake3)))]] ) (range 1 80)))
(defn memory-store []
  (let [blocks (atom {})]
    {:blocks blocks
     :get (fn [cid] (b/verify-block cid (get @blocks (.toString cid))))
     :put (fn [codec bytes] (let [cid (b/cid-of codec bytes :blake3)] (swap! blocks assoc (.toString cid) bytes) cid))}))

(deftest rust-hamt-bytes-and-cids
  (let [store (memory-store)
        tree (f/build host/hash-label modulus records)
        cid (wire/store-node store tree)]
    (is (= (get corpus "root") (.toString cid)))
    (is (= (get corpus "blocks") @(:blocks store)))))

(deftest serialized-forest-and-refusals
  (let [store (memory-store)
        cid (wire/store-forest store modulus (name-of 2) records)
        forest (wire/load-forest store cid)
        root (b/decode ((:get store) cid))]
    (is (= (f/build host/hash-label modulus records) (:tree forest)))
    (doseq [[name cids] records] (is (= cids (f/lookup host/hash-label (:tree forest) name))))
    (aset root "version" "99.0.0")
    (is (refused? #(wire/load-forest store ((:put store) 113 (b/encode root)))))
    (aset root "version" "0.1.0")
    (aset (aget root "root") 0 (b/u8 [0 0]))
    (is (refused? #(wire/load-forest store ((:put store) 113 (b/encode root)))))))

(deftest missing-or-tampered-node-never-rolls-back
  (let [store (memory-store)
        cid (wire/store-forest store modulus (name-of 2) records)
        child (first (remove #{(.toString cid)} (keys @(:blocks store))))
        before (get @(:blocks store) child)]
    ;; Every stored sparse child is reachable; remove one of the linked blocks.
    (swap! (:blocks store) dissoc child)
    (is (refused? #(wire/load-forest store cid)))
    (swap! (:blocks store) assoc child (update before 0 bit-xor 1))
    (is (refused? #(wire/load-forest store cid)))))

(deftest fresh-process-ciphertext-readback
  (let [base (path/resolve "../../.agent-output/wnfs-unit")
        _ (fs/mkdirSync base #js {:recursive true})
        root (fs/mkdtempSync (path/join base "forest-"))
        store (b/disk-store root)
        shape {:block-size m/max-plaintext-block :block-count 2}
        parts [(vec (repeat m/max-plaintext-block 42)) (vec (range 17))]
        content (mapv (fn [i plain]
                        (let [sealed (host/seal-block (vec (range 32)) plain shape i)]
                          [(name-of (inc i)) [(vec (.-bytes ((:put store) 85 sealed)))]])) (range 2) parts)
        cid (wire/store-forest store modulus (name-of 2) content)
        expected (.digest (.update (crypto/createHash "sha256") (b/u8 (vec (mapcat identity parts)))) "hex")
        run (fn [] (child/spawnSync js/process.execPath
                         #js ["node_modules/nbb/cli.js" "-cp" "src" "test/readback.cljc" root (.toString cid)]
                         #js {:encoding "utf8" :timeout 30000}))]
    (let [result (run)]
      (is (= 0 (.-status result)) (.-stderr result))
      (is (= expected (.trim (.-stdout result)))))
    (let [bytes (-> content first second first)
          file (path/join root (.toString (.decode CID (b/u8 bytes))))]
      (fs/writeFileSync file (b/u8 [0]))
      (is (not= 0 (.-status (run)))))
    (let [file (path/join root (.toString cid))]
      (fs/unlinkSync file)
      (is (not= 0 (.-status (run)))))))
