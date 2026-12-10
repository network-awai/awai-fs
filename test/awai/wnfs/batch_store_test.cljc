(ns awai.wnfs.batch-store-test
  (:require [cljs.test :refer [deftest is testing]]
            [clojure.string :as str]
            [awai.wnfs.batch-store :as batch]
            [awai.wnfs.blocks :as b]
            [awai.wnfs.wire :as wire]
            [awai.wnfs.private-tree :as tree]
            [awai.wnfs.private-node :as pn]
            [awai.wnfs.model-test :refer [refused?]]
            ["multiformats/cid" :refer [CID]]
            ["node:child_process" :as child]
            ["node:crypto" :as crypto]
            ["node:fs" :as fs]
            ["node:os" :as os]
            ["node:path" :as path]))

(defn with-dir [f]
  (let [dir (fs/mkdtempSync (path/join (os/tmpdir) "awai-batch-"))]
    (try (f (path/join dir "store")) (finally (fs/rmSync dir #js {:recursive true})))))
(defn random-block [n] (js/Uint8Array.from (crypto/randomBytes n)))
(defn same? [a b] (zero? (.compare js/Buffer a b)))
(defn packs [root] (vec (sort (filter #(re-find #"^pack-" %) (fs/readdirSync root)))))
(defn code [f] (try (f) nil (catch :default e (or (:code (ex-data e)) (keyword (.-code e))))))

(deftest round-trip-and-batching
  (with-dir
    (fn [root]
      (let [store (batch/batch-store root {:batch-bytes 1000})
            blocks (vec (for [n [0 1 59 60 91 92 127 128 300 300 300 300 16347 16348]] (random-block n)))
            cids (mapv #((:put store) 85 %) blocks)]
        (is (= (mapv #(.toString (b/cid-of 85 %)) blocks) (mapv #(.toString %) cids)))
        (doseq [[cid block] (map vector cids blocks)]
          (is (same? block ((:get-u8 store) cid)) "uncommitted blocks are readable by their writer")
          (is (= (vec block) ((:get store) cid))))
        ((:commit store))
        (is (= {:status :open :committed 14 :uncommitted 0 :pending-files 0} ((:status store))))
        (let [before (packs root)]
          (is (< 1 (count before)))
          ((:put store) 85 (first blocks)) ((:commit store))
          (is (= before (packs root)) "a stored block is not written again"))
        (let [again (batch/batch-store root)]
          (doseq [[cid block] (map vector cids blocks)] (is (same? block ((:get-u8 again) cid))))
          (is (= :missing-block (code #((:get again) (b/cid-of 85 (random-block 40)))))))))))

(deftest uncommitted-blocks-are-not-stored
  (with-dir
    (fn [root]
      (let [store (batch/batch-store root) cid ((:put store) 85 (random-block 100))]
        (is (= 1 (:uncommitted ((:status store)))))
        (is (= :missing-block (code #((:get (batch/batch-store root)) cid))))
        (is (= 1 (:pending-files ((:status (batch/batch-store root))))))
        ((:close store))
        (is (= [] (vec (fs/readdirSync root))))
        (is (= :closed-store (code #((:put store) 85 (random-block 1)))))))))

(deftest concurrent-writers
  (with-dir
    (fn [root]
      (let [one (batch/batch-store root) two (batch/batch-store root)
            shared (random-block 500)
            a ((:put one) 85 (random-block 100)) b ((:put two) 85 (random-block 100))
            s ((:put one) 85 shared) _ ((:put two) 85 shared)]
        ((:commit one)) ((:commit two))
        (is (= 2 (count (packs root))))
        (let [c ((:put one) 85 (random-block 100))]
          ((:commit one))
          (doseq [store [one two (batch/batch-store root)] cid [a b c s]]
            (is (some? ((:get-u8 store) cid)))))))))

(deftest reopening-finds-every-block
  ;; Opening reads many small blocks' headers at a time and steps over large blocks' data: mix them, around its 64 KiB.
  (with-dir
    (fn [root]
      (let [store (batch/batch-store root)
            ;; 63 bytes of data take 100 in the pack, so the 656th header starts 36 bytes before the 64 KiB end.
            sizes (concat (repeat 700 63) (repeat 40 0) (repeat 60 4000) [16347 16348 16349] (repeat 30 100) [65460 65499 65500 65536 262144]
                          (for [i (range 80)] (if (zero? (mod i 3)) (rand-int 100000) (rand-int 300))) [1])
            blocks (mapv random-block sizes)
            cids (mapv (fn [x codec] ((:put store) codec x)) blocks (cycle [85 113]))]
        ((:commit store))
        (let [again (batch/batch-store root)]
          (is (= (count (set (map str cids))) (:committed ((:status again)))))
          (doseq [[cid block] (map vector cids blocks)] (when-not (same? block ((:get-u8 again) cid)) (is false (str cid)))))))))

(deftest only-admitted-cids-are-indexed
  (doseq [offset [0 1 2 3]]
    (with-dir
      (fn [root]
        (let [store (batch/batch-store root)]
          ((:put store) 85 (random-block 50)) ((:commit store))
          (let [file (path/join root (first (packs root))) bytes (fs/readFileSync file)
                at (- (.-length bytes) 50 36)] ; the CID of the only block
            (aset bytes (+ at offset) 19)
            (fs/writeFileSync file bytes)
            (is (= :unsupported-cid (code #(batch/batch-store root))))))))))

(deftest damage-is-refused
  (letfn [(damaged [damage check]
            (with-dir
              (fn [root]
                (let [store (batch/batch-store root)
                      cids (vec (for [_ (range 3)] (let [cid ((:put store) 85 (random-block 5000))] ((:commit store)) cid)))]
                  (damage root (path/join root (second (packs root))))
                  (check root cids)))))
          (refuses-open [root _] (is (refused? #(batch/batch-store root))))]
    (testing "flipped data byte: other blocks stay readable, the damaged one is refused, and is not accepted as stored"
      (damaged (fn [_ file] (let [bytes (fs/readFileSync file)] (aset bytes 3000 (bit-xor 1 (aget bytes 3000))) (fs/writeFileSync file bytes)))
               (fn [root [x y z]]
                 (let [store (batch/batch-store root)]
                   (is (= :cid-mismatch (code #((:get-u8 store) y))))
                   (is (some? ((:get-u8 store) x))) (is (some? ((:get-u8 store) z)))))))
    (doseq [[what damage]
            {"truncated" (fn [_ file] (fs/truncateSync file 4000))
             "header only damaged" (fn [_ file] (let [bytes (fs/readFileSync file)] (aset bytes 2 255) (fs/writeFileSync file bytes)))
             "trailing byte" (fn [_ file] (fs/appendFileSync file (b/u8 [1])))
             "emptied" (fn [_ file] (fs/truncateSync file 0))
             "removed" (fn [_ file] (fs/unlinkSync file))
             "symlink" (fn [_ file] (fs/renameSync file (str file ".real")) (fs/symlinkSync (str file ".real") file))}]
      (testing what (damaged damage refuses-open)))))

;; Power loss. The store's durability steps go through `io`, so the test knows what had reached the disk:
;; file contents only after :sync, a published name only after :sync-dir. It stops at every step, then damages
;; everything that was not yet durable, and checks that each commit that returned is still readable.
(defn crash! [root {:keys [stop-at damage lose-names? honest? options]}]
  (let [steps (atom 0) synced (atom #{}) volatile-names (atom #{}) acked (atom [])
        step (fn [f] (when (= stop-at @steps) (throw (js/Error. "power cut"))) (swap! steps inc) (f))
        io {:write (fn [fd buffer] (step #((:write batch/disk-io) fd buffer)))
            :sync (fn [fd] (step #(when honest? ((:sync batch/disk-io) fd) (swap! synced conj (.-ino (fs/fstatSync fd))))))
            :publish (fn [temp target] (step #(do ((:publish batch/disk-io) temp target) (swap! volatile-names conj target))))
            :sync-dir (fn [dir] (step #(do ((:sync-dir batch/disk-io) dir) (reset! volatile-names #{}))))}
        store (batch/batch-store root (assoc options :io io))
        cut? (refused? #(dotimes [_ 3]
                          (let [pairs (vec (for [_ (range 2)] (let [x (random-block 700)] [((:put store) 85 x) x])))]
                            ((:commit store))
                            (swap! acked into pairs))))]
    (when cut?
      (is (= :store-failed (code #((:put store) 85 (random-block 1)))))
      (is (= :store-failed (code #((:commit store))))))
    (doseq [name (fs/readdirSync root) :let [file (path/join root name) stat (fs/statSync file)]]
      (when-not (contains? @synced (.-ino stat))
        (case damage
          :truncate (fs/truncateSync file (quot (.-size stat) 2))
          :zero (fs/writeFileSync file (js/Buffer.alloc (.-size stat)))
          :keep nil)))
    (when lose-names? (doseq [file @volatile-names] (fs/unlinkSync file)))
    {:cut? cut? :acked @acked
     :intact? (try (let [after (batch/batch-store root)]
                     (doseq [[cid bytes] @acked] (when-not (same? bytes ((:get-u8 after) cid)) (throw (js/Error. "wrong bytes"))))
                     ;; and the directory is still usable
                     (let [cid ((:put after) 85 (random-block 9))]
                       ((:commit after)) (some? ((:get (batch/batch-store root)) cid))))
                   (catch :default _ false))}))

(deftest power-loss-keeps-every-acknowledged-commit
  (doseq [damage [:truncate :zero :keep] lose-names? [true false]
          ;; One write for each commit; one for each block; and blocks too big to be held back.
          [options steps] [[{} 12] [{:buffer-bytes 1000} 15] [{:buffer-bytes 100} 18]]]
    (loop [stop-at 0]
      (let [{:keys [cut? intact? acked]} (with-dir #(crash! % {:stop-at stop-at :damage damage :lose-names? lose-names? :honest? true :options options}))]
        (is intact? (str "stop-at " stop-at " " damage " lose-names " lose-names? " acked " (count acked)))
        (if cut? (recur (inc stop-at)) (is (= steps stop-at)))))))

(deftest power-loss-model-detects-a-store-that-skips-fsync
  (doseq [damage [:truncate :zero]]
    (is (false? (:intact? (with-dir #(crash! % {:stop-at 99 :damage damage :lose-names? false :honest? false})))))))

(deftest killed-writers-keep-every-acknowledged-commit
  (with-dir
    (fn [root]
      (let [acked (atom [])]
        (doseq [timeout [2500 3100 3700]]
          (let [run (child/spawnSync js/process.execPath
                                     #js ["node_modules/nbb/cli.js" "-cp" "src:test" "test/batch-writer.cljs" root]
                                     #js {:timeout timeout :killSignal "SIGKILL" :encoding "utf8" :maxBuffer 100000000})]
            (is (= "SIGKILL" (.-signal run)))
            (swap! acked into (remove str/blank? (butlast (str/split (.-stdout run) #"\n" -1)))))
          (let [store (batch/batch-store root)]
            (doseq [cid @acked] ((:get-u8 store) (.parse CID cid)))))
        (is (pos? (count @acked)))))))

(deftest trees-are-durable-when-seal-returns
  (with-dir
    (fn [root]
      (let [setup (:setup (js->clj (js/JSON.parse (fs/readFileSync "test/corpus/ratchets-rust.json" "utf8")) :keywordize-keys true))
            data (random-block 300000)
            sealed (tree/seal-tree (batch/batch-store root) setup {["d" "big"] (tree/u8-source data)} 0)
            store (batch/batch-store root)
            forest (wire/open-forest store (:forest sealed))
            parts (atom [])]
        (pn/stream-file store forest (pn/resolve-node store forest (:access sealed) ["d" "big"]) #(swap! parts conj %))
        (is (same? data (js/Buffer.concat (into-array @parts))))
        (is (refused? #(tree/seal-tree (batch/batch-store root {:io (assoc batch/disk-io :sync (fn [_] (throw (js/Error. "EIO"))))})
                                       setup {["x"] (tree/byte-source [1 2 3])} 0))
            "a failed commit never returns a root")))))
