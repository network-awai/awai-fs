(ns awai.graph.pool-test
  (:require [cljs.test :refer [deftest is testing]]
            [awai.graph.drive :as drive]
            [awai.graph.drive-test :refer [code with-dir open random read-bytes secret source text read-text]]
            [awai.graph.object :as o]
            [awai.graph.pool :as pool]
            [awai.graph.saver :as saver]
            [awai.wnfs.batch-store :as batch]
            [awai.wnfs.blocks :as b]
            [awai.wnfs.model :as m]
            ["node:fs" :as fs]
            ["node:path" :as path]
            ["node:worker_threads" :as wt]))

(defn spawn [data]
  (wt/Worker. "./node_modules/nbb/cli.js" #js {:workerData data :argv #js ["-cp" "src" "src/awai/graph/worker.cljs"]}))
(defn open-threaded
  ([dir] (open-threaded dir {}))
  ([dir options]
   (fs/mkdirSync dir #js {:recursive true})
   (drive/open-drive (batch/batch-store (path/join dir "blocks")) dir secret (merge {:spawn spawn :threads 3} options))))
(def size (+ 777 (* 70 m/max-plaintext-block))) ; over the threshold, not whole chunks
(defn mixed
  "Random data with compressible chunks in it."
  []
  (doto (random size) (.fill 5 (* 3 m/max-plaintext-block) (* 9 m/max-plaintext-block))))
(defn same? [a b] (zero? (.compare js/Buffer a b)))

(deftest threads-store-the-same-bytes
  (with-dir
    (fn [dir]
      (let [data (mixed) one (open (path/join dir "one")) many (open-threaded (path/join dir "many"))
            h1 (drive/commit! one nil {"big" (source data) "small" (text "x")} 0)
            h2 (drive/commit! many nil {"big" (source data) "small" (text "x")} 0)]
        (is (some? @(:pool (:ctx many))))
        (is (same? (:ref h1) (:ref h2)) "same root, so the same objects")
        (is (same? data (read-bytes many h2 "big")))
        (is (same? data (read-bytes (open (path/join dir "many")) h2 "big")))
        (testing "more work on the same threads, starting on any slot"
          (reduce (fn [head i]
                    (let [data (random (* (+ 64 i) m/max-plaintext-block)) head (drive/commit! many head {"big" (source data)} 0)]
                      (is (same? data (read-bytes many head "big")))
                      head))
                  h2 (range 5)))
        (drive/close! many)))))

(deftest many-files-share-the-threads
  (with-dir
    (fn [dir]
      (let [block m/max-plaintext-block
            data (into {} (map (fn [i n] [(str "f" i) (random n)]) (range)
                               (concat [0 512 513 block (inc block) (* 9 block) 0 10] (repeat 70 1000) [(* 3 block) 5])))
            sources (update-vals data source)
            one (open (path/join dir "one")) many (open-threaded (path/join dir "many"))
            h1 (drive/commit! one nil sources 0) h2 (drive/commit! many nil sources 0)]
        (is (same? (:ref h1) (:ref h2)))
        (doseq [[p bytes] data] (when-not (same? bytes (read-bytes many h2 p)) (is false p)))
        (testing "one bad file among many saves nothing"
          (is (= :source-changed (code #(drive/commit! many h2 (assoc-in sources ["f20" :read-block] (fn [_] (m/reject :source-changed))) 0))))
          (is (= :invalid-length (code #(drive/commit! many h2 (assoc-in sources ["f30" :read-block] (fn [_] (js/Uint8Array. 3))) 0))))
          (is (= 1 (:sequence (drive/head many)))))
        (testing "changes and removals together"
          (let [h3 (drive/commit! many h2 (assoc sources "f1" nil "f40" (text "new")) 0)]
            (is (= (dec (count data)) (:files h3)))
            (is (= "new" (read-text many h3 "f40")))))
        (drive/close! many)))))

(deftest threads-read-small-files
  (with-dir
    (fn [dir]
      (let [block m/max-plaintext-block
            data (into {} (map (fn [i n] [(str "f" i) (random n)]) (range) (concat [0 512 513 block (inc block)] (repeat 70 1000))))
            file #(path/join dir (str "日本-" %))
            _ (doseq [[p bytes] data] (fs/writeFileSync (file p) bytes))
            never (fn [p] (fn [i] (if (<= 513 (.-length (get data p)) block) (m/reject :read-by-the-caller) ((:read-block (source (get data p))) i))))
            sources (into {} (map (fn [[p bytes]] [p (assoc (source bytes) :file (file p) :read-block (never p))])) data)
            one (open (path/join dir "one")) many (open-threaded (path/join dir "many"))
            h1 (drive/commit! one nil (update-vals data source) 0) h2 (drive/commit! many nil sources 0)]
        (is (same? (:ref h1) (:ref h2)) "same objects as when the caller reads")
        (testing "a file that is not what the caller saw saves nothing"
          (let [refused (fn [damage]
                          (let [p "f20" name (file p)]
                            (damage name)
                            (let [result (code #(drive/commit! many h2 sources 0))]
                              (fs/rmSync name #js {:recursive true :force true})
                              (fs/writeFileSync name (get data p))
                              result)))]
            (is (= :source-changed (refused #(fs/appendFileSync % "x"))))
            (is (= :source-changed (refused #(fs/truncateSync % 999))))
            (is (= :source-unreadable (refused #(fs/unlinkSync %))))
            (is (= :source-unreadable (refused #(do (fs/renameSync % (str % ".real")) (fs/symlinkSync (str % ".real") %)))))
            (is (= :invalid-source-file (refused #(do (fs/unlinkSync %) (fs/mkdirSync %)))))
            (is (= :file-source-bound (code #(drive/commit! many h2 (assoc-in sources ["f20" :file] (apply str (repeat 300000 "a"))) 0))))
            (is (= 1 (:sequence (drive/head many))))))
        (let [h3 (drive/commit! many h2 sources 0) seen (atom [])]
          (is (same? (:root h1) (:root h3)))
          (drive/each-file many h3 (fn [path size mtime mode] (swap! seen conj {:path path :size size :mtime mtime :mode mode})))
          (is (= @seen (vec (drive/files many h3)))))
        (drive/each-file many nil (fn [& _] (is false "an empty drive has no files")))
        (drive/close! many)))))

(deftest failures-do-not-break-the-next-job
  (with-dir
    (fn [dir]
      (let [data (mixed) d (open-threaded dir) head (drive/commit! d nil {"big" (source data)} 0)]
        (testing "a reader that stops half way"
          (doseq [stop [0 1 5 70]]
            (let [seen (atom -1)]
              (is (= :stopped (code #(drive/read-file d head "big" (fn [_] (when (= stop (swap! seen inc)) (m/reject :stopped)))))))
              (is (same? data (read-bytes d head "big"))))))
        (testing "a source that fails half way saves nothing"
          (let [good (source data)
                bad (update good :read-block (fn [read] (fn [i] (if (= i 40) (m/reject :source-changed) (read i)))))]
            (is (= :source-changed (code #(drive/commit! d head {"other" bad} 0))))
            (is (= (:sequence head) (:sequence (drive/head d))))
            (is (= ["big" "other"] (map :path (drive/files d (drive/commit! d head {"other" good} 0)))))))
        (drive/close! d)
        (is (= :closed-pool (code #(read-bytes d head "big"))))))))

(deftest threads-refuse-damage
  (with-dir
    (fn [dir]
      (let [d (open-threaded dir) head (drive/commit! d nil {"big" (source (mixed))} 0)
            ctx (:ctx d) threads @(:pool ctx)
            refs (vec (repeatedly 4 #(o/put-chunk! ctx (random 1000))))
            fetch (fn [ctx refs] (code #(pool/fetch-chunks threads ctx refs identity)))
            flip (fn [ref i] (let [x (js/Buffer.from ref)] (aset x i (bit-xor 1 (aget x i))) x))
            answering (fn [f] (assoc-in ctx [:store :get-unverified] (fn [cid] (f ((:get-unverified (:store ctx)) cid)))))]
        (is (nil? (fetch ctx refs)))
        (is (= :authentication-failed (fetch ctx (update refs 2 flip 40))))
        (is (= :missing-block (fetch ctx (update refs 2 flip 4))))
        (is (= :cid-mismatch (fetch (answering #(doto % (aset 5 (bit-xor 1 (aget % 5))))) refs)))
        (is (= :cid-mismatch (fetch (answering #(.subarray % 1)) refs)))
        (is (= :cid-mismatch (fetch (answering (fn [_] (js/Buffer.alloc 0))) refs)))
        (is (= :object-bound (fetch (answering (fn [_] (js/Buffer.alloc 300000))) refs)))
        (is (= :authentication-failed (fetch ctx [(o/put! ctx "node" (random 50))])))
        (is (= :unknown-chunk (fetch ctx [(o/put! ctx "chunk" (js/Buffer.from #js [9 9]))])))
        (is (nil? (fetch ctx refs)) "and still works")
        (drive/close! d)))))

(deftest a-dead-thread-is-an-error-not-a-hang
  (with-dir
    (fn [dir]
      (let [spawned (atom 0)
            d (open-threaded dir {:timeout-ms 1500
                                  :spawn (fn [data] (if (= 2 (swap! spawned inc)) (wt/Worker. "" #js {:eval true}) (spawn data)))})]
        (is (= :worker-timeout (code #(drive/commit! d nil {"big" (source (mixed))} 0))))
        (is (nil? (drive/head d)))
        (is (= :closed-pool (code #(drive/commit! d nil {"big" (source (mixed))} 0))))
        (drive/close! d)))))

(deftest a-trusted-hash-is-checked-on-read
  (with-dir
    (fn [dir]
      (let [store (batch/batch-store (path/join dir "blocks")) bytes (random 100) wrong (b/cid-of 85 (random 100))]
        ((:put-hashed store) wrong bytes)
        (is (= :cid-mismatch (code #((:get-u8 store) wrong))))
        ((:commit store))
        (is (= :cid-mismatch (code #((:get-u8 store) wrong))))
        (is (= :cid-mismatch (code #((:put-hashed store) wrong bytes))) "existing bytes must verify")))))

(deftest a-raw-block-is-stored-as-any-other
  (with-dir
    (fn [dir]
      (let [one (batch/batch-store (path/join dir "one")) two (batch/batch-store (path/join dir "two") {:buffer-bytes 5000})
            blocks (map random [1 91 92 127 128 4096 4900 4957 4958 6000 16347 16348 262144])
            hash #(.-digest (.-multihash (b/cid-of 85 %)))
            pack #(fs/readFileSync (path/join dir % "pack-00000001.car"))]
        (doseq [bytes blocks]
          ((:put one) 85 bytes)
          ((:put-raw-hashed two) (hash bytes) bytes #(throw (js/Error. "not needed")))
          (is (same? bytes ((:get-u8 two) (b/cid-of 85 bytes))) "readable before it is committed"))
        ((:commit one)) ((:commit two))
        (is (same? (pack "one") (pack "two")))
        (is (every? #(same? % ((:get-u8 (batch/batch-store (path/join dir "two"))) (b/cid-of 85 %))) blocks))
        (testing "once more is no new block, and the stored one must verify"
          (doseq [bytes blocks] ((:put-raw-hashed two) (hash bytes) bytes #(b/cid-of 85 bytes)))
          (is (= 0 (:uncommitted ((:status two)))))
          (let [wrong (b/cid-of 85 (random 9))]
            ((:put-raw-hashed two) (.-digest (.-multihash wrong)) (random 100) #(do wrong))
            (is (= :cid-mismatch (code #((:put-raw-hashed two) (.-digest (.-multihash wrong)) (random 100) (fn [] wrong)))))))
        (testing "a full batch commits by itself"
          (let [small (batch/batch-store (path/join dir "three") {:batch-bytes 1000}) bytes (random 2000)]
            ((:put-raw-hashed small) (hash bytes) bytes identity)
            (is (= 1 (:committed ((:status small)))))))))))

(deftest files-are-sealed-while-more-are-found
  (with-dir
    (fn [dir]
      (let [src (path/join dir "src") file #(path/join src (str "d" (mod % 7)) (str "f" %))
            save (fn [d] (saver/save! d src #js {:op "save"} 0))
            many (open-threaded (path/join dir "many"))]
        (dotimes [i 300]
          (fs/mkdirSync (path/dirname (file i)) #js {:recursive true})
          (fs/writeFileSync (file i) (random (nth [0 1 512 513 4096 262127 262128 262129 600000] (if (< i 18) (mod i 9) 4)))))
        (is (= 300 (:changed (save many)) (:changed (save (open (path/join dir "one"))))))
        (let [roots (map #(.toString (js/Buffer.from (:root (drive/head %))) "hex") [many (open (path/join dir "one"))])]
          (is (apply = roots) "the same tree as without threads"))
        (let [head (drive/head many)]
          (is (every? #(same? (fs/readFileSync (file %)) (read-bytes many head (path/join (str "d" (mod % 7)) (str "f" %)))) (range 300))))
        (testing "few changes"
          (fs/writeFileSync (file 3) "new") (fs/writeFileSync (file 4) (random 5000))
          (is (= {:sequence 2 :changed 2} (save many)))
          (is (= "new" (read-text many (drive/head many) "d3/f3"))))
        (testing "a failure part way leaves the threads usable"
          (dotimes [i 150] (fs/writeFileSync (file i) (random 4097)))
          (fs/chmodSync (file 100) 0)
          (is (= :source-unreadable (code #(save many))))
          (is (= 2 (:sequence (drive/head many))))
          (fs/chmodSync (file 100) 384)
          (is (= {:sequence 3 :changed 150} (save many)))
          (is (every? #(same? (fs/readFileSync (file %)) (read-bytes many (drive/head many) (path/join (str "d" (mod % 7)) (str "f" %)))) (range 300))))
        (testing "one at a time"
          (let [s (drive/sealer many) sources (mapv #((:add! s) {:size 4097 :file (file %) :read-block identity}) (range 70))]
            (is (= :busy-pool (code #(drive/commit! many (drive/head many) {"big" (source (mixed))} 0))))
            (is (= :unfinished-sealer (code #(drive/commit! many (drive/head many) {"x" (first sources)} 0))))
            ((:close! s)) ((:close! s))
            (is (= 3 (:sequence (drive/head many))))
            (is (= 4 (:sequence (drive/commit! many (drive/head many) {"big" (source (mixed))} 0))))))
        (drive/close! many)))))
