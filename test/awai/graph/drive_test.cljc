(ns awai.graph.drive-test
  (:require [cljs.test :refer [deftest is testing]]
            [awai.graph.drive :as drive]
            [awai.graph.object :as o]
            [awai.graph.tree :as t]
            [awai.wnfs.batch-store :as batch]
            [awai.wnfs.blocks :as b]
            [awai.wnfs.model :as m]
            [awai.wnfs.private-tree :as tree]
            ["node:crypto" :as crypto]
            ["node:fs" :as fs]
            ["node:os" :as os]
            ["node:path" :as path]))

(def secret (vec (range 32)))
(defn code [f] (try (f) nil (catch :default e (or (:code (ex-data e)) (keyword (or (.-code e) (.-message e)))))))
(defn with-dir [f]
  (let [dir (fs/mkdtempSync (path/join (os/tmpdir) "awai-graph-"))]
    (try (f dir) (finally (fs/rmSync dir #js {:recursive true})))))
(defn open
  ([dir] (open dir secret))
  ([dir secret] (fs/mkdirSync dir #js {:recursive true}) (drive/open-drive (batch/batch-store (path/join dir "blocks")) dir secret)))
(defn memory-drive [dir]
  (let [blocks (atom {})
        get-u8 (fn [cid] (b/verify-block cid (or (get @blocks (.toString cid)) (m/reject :missing-block))))]
    (assoc (drive/open-drive {:get-u8 get-u8 :put (fn [codec bytes] (let [cid (b/cid-of codec bytes)] (swap! blocks assoc (.toString cid) bytes) cid))}
                             dir secret)
           :blocks blocks)))
(defn source [bytes] (tree/u8-source (js/Uint8Array.from bytes)))
(defn text [s] (source (js/Buffer.from s)))
(defn random [n] (crypto/randomBytes n))
(defn read-bytes [d head p] (let [parts (atom [])] (drive/read-file d head p #(swap! parts conj (js/Buffer.from %))) (js/Buffer.concat (into-array @parts))))
(defn read-text [d head p] (.toString (read-bytes d head p)))
(defn paths [d head & args] (mapv :path (apply drive/files d head args)))

(deftest sizes-round-trip-after-reopening
  (with-dir
    (fn [dir]
      (let [block m/max-plaintext-block
            data (into {} (for [n [0 1 511 512 513 4096 (dec block) block (inc block) (* 2 block) (* 8 block) (inc (* 8 block)) (+ 5 (* 11 block))]
                                [kind bytes] {"random" (random n) "zero" (js/Buffer.alloc n)}]
                            [(str kind "/" n) bytes]))]
        (drive/commit! (open dir) nil (update-vals data source) 7)
        (let [d (open dir) head (drive/head d)]
          (is (= {:sequence 1 :time 7 :files (count data)} (select-keys head [:sequence :time :files])))
          (is (= (sort (keys data)) (paths d head)))
          (doseq [[p bytes] data]
            (is (zero? (.compare js/Buffer bytes (read-bytes d head p))) p)
            (is (= {:path p :size (.-length bytes) :mtime 0 :mode 420} (drive/stat d head p)))))))))

(deftest long-files-use-lists
  (with-dir
    (fn [dir]
      ;; 4,001 chunks, all the same block: more than one list, little data.
      (let [d (memory-drive dir) block m/max-plaintext-block size (+ 1 (* 4000 block)) full (js/Uint8Array. block)
            head (drive/commit! d nil {"big" {:size size :read-block #(if (< % 4000) full (js/Uint8Array.from #js [9]))}} 0)
            total (atom 0) last-byte (atom nil)]
        (drive/read-file d head "big" #(do (swap! total + (.-length %)) (reset! last-byte (aget % (dec (.-length %))))))
        (is (= [size 9] [@total @last-byte]))
        (is (= 2 (.-length (aget (aget (t/lookup (:ctx d) (:root head) "big") 4) 1))))))))

(deftest edits-match-a-model
  (with-dir
    (fn [dir]
      (let [d (memory-drive dir)
            step (fn [[head model]]
                   (let [n (rand-nth [1 1 3 50 400])
                         adds (into {} (for [_ (range n)] [(str "d" (rand-int 9) "/" (rand-int 2000)) (str (rand-int 1000000))]))
                         removes (take (rand-nth [0 1 n (* 2 n)]) (remove adds (shuffle (keys model))))
                         head (drive/commit! d head (merge (update-vals adds text) (zipmap removes (repeat nil))) 0)
                         model (into (sorted-map) (apply dissoc (merge model adds) removes))]
                     (is (= (count model) (:files head)))
                     (is (= (vec (keys model)) (paths d head)))
                     [head model]))
            [head model] (nth (iterate step [nil (sorted-map)]) 25)]
        (doseq [[p s] model] (when-not (= s (read-text d head p)) (is (= s (read-text d head p)) p)))
        (is (= (filterv #(re-find #"^d3/" %) (keys model)) (paths d head "d3")))
        (is (nil? (drive/stat d head "d3")))
        (testing "down to empty and up again"
          (let [empty-head (drive/commit! d head (zipmap (keys model) (repeat nil)) 0)]
            (is (= [0 nil []] [(:files empty-head) (:root empty-head) (paths d empty-head)]))
            (is (= ["x"] (paths d (drive/commit! d empty-head {"x" (text "1")} 0))))))
        (testing "history still reads"
          (is (= (:files (drive/parent d head)) (count (paths d (drive/parent d head))))))))))

(deftest an-edit-rewrites-few-objects
  (with-dir
    (fn [dir]
      (let [d (memory-drive dir) head (drive/commit! d nil (into {} (for [i (range 5000)] [(str "f" i) (text (str i))])) 0)
            before (count @(:blocks d))
            after (drive/commit! d head {"f2500" (text "changed")} 0)]
        ;; commit + at most 3 tree levels (the file is inline)
        (is (<= (- (count @(:blocks d)) before) 4))
        (is (= ["changed" "2501" "2500"] [(read-text d after "f2500") (read-text d after "f2501") (read-text d head "f2500")]))))))

(deftest same-data-is-stored-once-and-only-for-one-owner
  (with-dir
    (fn [dir]
      (let [d (memory-drive dir) data (random 600000)
            h1 (drive/commit! d nil {"a" (source data)} 0) n (count @(:blocks d)) chunks (set (keys @(:blocks d)))
            h2 (drive/commit! d h1 {"b/copy" (source data)} 0)
            _ (is (= 2 (- (count @(:blocks d)) n)) "a node and a commit; no file data")
            other-dir (path/join dir "other") _ (fs/mkdirSync other-dir)
            other (assoc (drive/open-drive (:store (:ctx d)) other-dir (assoc secret 0 99)) :x 1)
            _ (drive/commit! other nil {"a" (source data)} 0)]
        (is (= 2 (:files h2)))
        (is (= 7 (- (count @(:blocks d)) n)) "another secret shares nothing: 2 above, then 3 chunks, a node and a commit")
        (is (some? chunks))))))

(deftest compression
  (with-dir
    (fn [dir]
      (let [d (memory-drive dir) _ (drive/commit! d nil {"zeros" (source (js/Buffer.alloc 200000))} 0)]
        (is (< (reduce + (map #(.-length %) (vals @(:blocks d)))) 3000)))
      (let [ctx (:ctx (memory-drive dir))
            zlib (js/process.getBuiltinModule "zlib")
            bomb (js/Buffer.concat #js [(js/Buffer.from #js [1]) (.zstdCompressSync zlib (js/Buffer.alloc 50000000))])]
        (is (= :invalid-compression (code #(o/fetch-chunk ctx (o/put! ctx "chunk" bomb)))))
        (is (= :invalid-compression (code #(o/fetch-chunk ctx (o/put! ctx "chunk" (js/Buffer.from #js [1 2 3]))))))
        (is (= :unknown-chunk (code #(o/fetch-chunk ctx (o/put! ctx "chunk" (js/Buffer.from #js [2 2 3]))))))
        (is (= :chunk-bound (code #(o/fetch-chunk ctx (o/put! ctx "chunk" (js/Buffer.from #js [0]))))))))))

(deftest objects-are-bound-to-kind-key-and-secret
  (with-dir
    (fn [dir]
      (let [ctx (:ctx (memory-drive dir)) payload (random 100) ref (o/put! ctx "node" payload)
            flip (fn [i] (let [x (js/Buffer.from ref)] (aset x i (bit-xor 1 (aget x i))) x))]
        (is (zero? (.compare js/Buffer payload (o/fetch ctx "node" ref))))
        (is (zero? (.compare js/Buffer ref (o/put! ctx "node" payload))) "deterministic")
        (is (not (zero? (.compare js/Buffer ref (o/put! ctx "chunk" payload)))))
        (is (= :authentication-failed (code #(o/fetch ctx "chunk" ref))))
        (is (= :authentication-failed (code #(o/fetch ctx "node" (flip 40)))))
        (is (= :missing-block (code #(o/fetch ctx "node" (flip 3)))))
        (is (= :invalid-ref (code #(o/fetch ctx "node" (.subarray ref 1)))))
        (testing "a key is never used for two payloads"
          (let [keys (for [n (range 300)] (.toString (.subarray (o/put! ctx "chunk" (js/Buffer.from (str n))) 32) "hex"))]
            (is (= 300 (count (set keys))))))))))

(deftest damaged-stores-are-refused
  (with-dir
    (fn [dir]
      (let [d (memory-drive dir) files (into {} (for [i (range 200)] [(str "f" i) (text (apply str (repeat 300 i)))]))
            _ (drive/commit! d nil files 0) good @(:blocks d)
            read-all (fn [] (let [d (assoc-in d [:ctx :nodes] (atom {})) head (drive/head d)]
                              (doseq [p (paths d head)] (read-bytes d head p))))]
        (is (nil? (code read-all)))
        (doseq [[k bytes] good]
          (reset! (:blocks d) (assoc good k (let [x (js/Buffer.from bytes)] (aset x 0 (bit-xor 1 (aget x 0))) x)))
          (is (= :cid-mismatch (code read-all)))
          (reset! (:blocks d) (dissoc good k))
          (is (= :missing-block (code read-all))))))))

(deftest hostile-trees-are-refused
  ;; Made with the owner's secret, so only the structural checks can refuse them.
  (with-dir
    (fn [dir]
      (let [{:keys [ctx]} (memory-drive dir)
            node (fn [& value] (o/put! ctx "node" (o/encode (into-array value))))
            entry (fn [p] #js [p 1 0 0 (js/Uint8Array. 1)])
            leaf (fn [& ps] (node 0 (into-array (map entry ps))))
            list-all #(doall (t/entries ctx % ""))]
        (is (= 2 (count (list-all (leaf "a" "b")))))
        (doseq [[expected ref]
                [[:unordered-node (leaf "b" "a")] [:unordered-node (leaf "a" "a")]
                 [:invalid-path (leaf "../a")] [:invalid-node (node 2 #js [(entry "a")])] [:invalid-node (node 0 #js [])]
                 [:invalid-node (node 0 (into-array (map #(entry (str %)) (range 1000 1065))))]
                 [:invalid-entry (node 0 #js [#js ["a" 2 0 0 (js/Uint8Array. 1)]])]
                 [:invalid-entry (node 0 #js [#js ["a" -1 0 0 (js/Uint8Array. 1)]])]
                 [:invalid-entry (node 0 #js [#js ["a" 600 0 0 #js [0 #js []]]])]
                 [:invalid-entry (node 0 #js [#js ["a" 600 0 0 #js [0 #js [(js/Uint8Array. 64) (js/Uint8Array. 64)]]]])]
                 [:invalid-entry (node 0 #js [#js ["a" 600 0 0 #js [2 #js [(js/Uint8Array. 64)]]]])]
                 [:invalid-ref (node 1 #js [#js ["a" (js/Uint8Array. 63)]])]
                 [:node-out-of-range (node 1 #js [#js ["a" (leaf "a" "c")] #js ["b" (leaf "b")]])]
                 [:node-out-of-range (node 1 #js [#js ["b" (leaf "a")]])]
                 [:tree-depth (nth (iterate (fn [ref] (node 1 #js [#js ["a" ref]])) (leaf "a")) 13)]
                 [:invalid-cbor (o/put! ctx "node" (js/Buffer.from #js [255]))]
                 [:invalid-cbor (o/put! ctx "node" (js/Buffer.from #js [0x82 0x18 0 0x80]))]]]
          (is (= expected (code #(list-all ref))) (str expected)))))))

(deftest a-recorded-size-must-match-the-chunks
  (with-dir
    (fn [dir]
      (let [{:keys [ctx] :as d} (memory-drive dir) block m/max-plaintext-block
            full (o/put-chunk! ctx (random block)) short (o/put-chunk! ctx (random 1000))
            read (fn [size & refs]
                   (let [root (o/put! ctx "node" (o/encode #js [0 (into-array [#js ["a" size 0 0 #js [0 (into-array refs)]]])]))]
                     (code #(drive/read-file d {:root root} "a" identity))))]
        (is (nil? (read (+ block 1000) full short)))
        (doseq [refused [(read (+ block 1001) full short) (read (+ block 999) full short) (read (+ block 1000) short full)
                         (read 999 short) (read (* 2 block) full short)]]
          (is (= :file-size refused)))
        (testing "a list that ends early"
          (let [root (o/put! ctx "node" (o/encode #js [0 #js [#js ["a" (* 2 block) 0 0 #js [1 #js [(o/put! ctx "list" full)]]]]]))]
            (is (= :file-size (code #(drive/read-file d {:root root} "a" identity))))))))))

(deftest invalid-changes-are-refused
  (with-dir
    (fn [dir]
      (let [d (memory-drive dir) head (drive/commit! d nil {"a/b" (text "1") "c" (text "2")} 0)]
        (doseq [p ["" "/a" "a/" "a//b" "." ".." "a/../b" "a/." "a\u0000" (apply str (repeat 1025 "a")) "\ud800" nil 5]]
          (is (= :invalid-path (code #(drive/commit! d head {p (text "x")} 0))) (pr-str p)))
        (doseq [p ["..." "a..b" ".hidden" "a/..b" "資料/é" "a\\b"]]
          (is (= p (t/admit-path p))))
        (doseq [changes [{"a" (text "x")} {"c/d" (text "x")} {"x" (text "1") "x/y" (text "2")} {"a/b/c/d" (text "x")}
                         {"a/b" nil "a" (text "x") "a/z" (text "y")}]]
          (is (= :path-conflict (code #(drive/commit! d head changes 0))) (pr-str (keys changes))))
        (is (= :missing-path (code #(drive/commit! d head {"nope" nil} 0))))
        (doseq [bad [{:mtime -1} {:mode 1.5} {:mtime nil} {:mode "644"}]]
          (is (= :invalid-changes (code #(drive/commit! d head {"x" (merge (text "x") bad)} 0)))))
        (is (= :missing-path (code #(drive/read-file d head "nope" identity))))
        (is (= :invalid-length (code #(drive/commit! d head {"x" {:size 5 :read-block (fn [_] (js/Uint8Array. 4))}} 0))))
        (is (= ["a" "c"] (paths d (drive/commit! d head {"a/b" nil "a" (text "now a file")} 0))))))))

(deftest heads
  (with-dir
    (fn [dir]
      (let [d (open dir)]
        (is (nil? (drive/head d)))
        (is (= :head-rollback (code #(drive/head d {:min-sequence 1}))))
        (let [h1 (drive/commit! d nil {"a" (text "1")} 0) other (open dir)
              h2 (drive/commit! d h1 {"a" (text "2")} 0)]
          (testing "the second writer on the same base is refused and changes nothing"
            (is (= :head-conflict (code #(drive/commit! other h1 {"a" (text "3")} 0))))
            (is (= :head-conflict (code #(drive/commit! other nil {"a" (text "3")} 0))))
            (is (= "2" (read-text other (drive/head other) "a"))))
          (testing "rollback and swapped heads"
            (let [file #(path/join dir (str "head-0000000" %)) newest (fs/readFileSync (file 2))]
              (is (= :authentication-failed (code #(drive/head (open dir (assoc secret 0 1))))))
              (fs/unlinkSync (file 2))
              (is (= 1 (:sequence (drive/head d))))
              (is (= :head-rollback (code #(drive/head d {:min-sequence 2}))))
              (fs/copyFileSync (file 1) (file 2))
              (is (= :authentication-failed (code #(drive/head d))))
              (doseq [bad [(.subarray newest 0 50) (js/Buffer.alloc 0) (js/Buffer.concat #js [newest (js/Buffer.from "x")])]]
                (fs/writeFileSync (file 2) bad)
                (is (contains? #{:authentication-failed :invalid-head} (code #(drive/head d)))))
              (fs/unlinkSync (file 2)) (fs/symlinkSync (file 1) (file 2))
              (is (= :ELOOP (code #(drive/head d))))
              (fs/unlinkSync (file 2)) (fs/writeFileSync (file 2) newest)
              (is (= (:sequence h2) (:sequence (drive/head d)))))))))))

;; Stops at each durability step of block and head writes, damages whatever was not yet durable, and checks that every
;; commit that returned is still the newest head or an ancestor of it, and reads correctly.
(defn crash! [dir stop-at damage honest?]
  (let [steps (atom 0) synced (atom #{}) volatile-names (atom #{}) acked (atom [])
        step (fn [f] (when (= stop-at @steps) (throw (js/Error. "power cut"))) (swap! steps inc) (f))
        wrap (fn [io] {:write (fn [fd bytes] (step #((:write io) fd bytes)))
                       :sync (fn [fd] (step #(when honest? ((:sync io) fd) (swap! synced conj (.-ino (fs/fstatSync fd))))))
                       :publish (fn [a b] (step #(do ((:publish io) a b) (swap! volatile-names conj b))))
                       :sync-dir (fn [x] (step #(do ((:sync-dir io) x)
                                                    (swap! volatile-names (fn [names] (into #{} (remove (fn [n] (= x (path/dirname n)))) names))))))})
        _ (fs/mkdirSync dir #js {:recursive true})
        d (assoc (drive/open-drive (batch/batch-store (path/join (fs/realpathSync dir) "blocks") {:io (wrap batch/disk-io)}) dir secret)
                 :io (wrap drive/disk-io))
        cut? (try (reduce (fn [head i] (let [h (drive/commit! d head {(str "f" i) (text (apply str (repeat 600 i)))} 0)] (swap! acked conj i) h)) nil (range 2))
                  false (catch :default e (when-not (= "power cut" (.-message e)) (throw e)) true))]
    (doseq [sub [dir (path/join dir "blocks")] name (fs/readdirSync sub) :let [file (path/join sub name) stat (fs/statSync file)]
            :when (and (.isFile stat) (not (contains? @synced (.-ino stat))))]
      (if (= damage :zero) (fs/writeFileSync file (js/Buffer.alloc (.-size stat))) (fs/truncateSync file (quot (.-size stat) 2))))
    (when (= damage :lose-names) (doseq [n @volatile-names] (fs/unlinkSync n)))
    {:cut? cut? :stop-at stop-at
     :intact? (try (let [d (open dir) head (drive/head d)]
                     (and (>= (or (:sequence head) 0) (count @acked))
                          (every? #(= (apply str (repeat 600 %)) (read-text d head (str "f" %))) @acked)
                          (some? (drive/commit! d head {"again" (text "x")} 0))))
                   (catch :default _ false))}))
(deftest power-loss-keeps-every-saved-commit
  (doseq [damage [:truncate :zero :lose-names]]
    (loop [n 0]
      (let [{:keys [cut? intact?]} (with-dir #(crash! (path/join % "d") n damage true))]
        (is intact? (str damage " at step " n))
        (when cut? (recur (inc n))))))
  (is (false? (:intact? (with-dir #(crash! (path/join % "d") 999 :zero false)))) "the model notices a store that skips fsync"))

(deftest copying-live-data
  (with-dir
    (fn [dir]
      (let [d (open (path/join dir "a"))
            head (reduce (fn [head i] (drive/commit! d head {"changing" (source (random 5000)) (str "f" i) (text (str i))} 0)) nil (range 12))
            head (drive/commit! d head {"big" (source (random (* 9 m/max-plaintext-block)))} 0)
            target (open (path/join dir "b"))
            {:keys [objects]} (drive/copy-live! d target 2)
            fresh (open (path/join dir "b")) copied (drive/head fresh)]
        (is (= 14 (:files head) (:files copied)))
        (is (= (:sequence head) (:sequence copied)))
        (doseq [p (paths d head)] (is (zero? (.compare js/Buffer (read-bytes d head p) (read-bytes fresh copied p)))))
        (is (= 13 (:files (drive/parent fresh copied))))
        (is (= :missing-block (code #(drive/parent fresh (drive/parent fresh copied)))))
        (is (< objects (:committed ((:status (:store (:ctx d)))))))
        (is (= 1 (count (filter #(re-find #"^pack-" %) (fs/readdirSync (path/join dir "b" "blocks"))))))
        (is (= 14 (:sequence (drive/commit! fresh copied {"new" (text "x")} 0))))
        (is (= :invalid-copy (code #(drive/copy-live! d fresh 1))))
        (is (= :invalid-copy (code #(drive/copy-live! d d 1))))
        (is (= :invalid-copy (code #(drive/copy-live! d (open (path/join dir "c")) 0))))))))

(deftest whiteout-lifecycle-and-v1-compat
  (with-dir
    (fn [dir]
      (let [d (open dir)
            h1 (drive/commit! d nil {"a.txt" (text "one") "dir/b.txt" (text "two")} 0)]
        (is (= 1 (:version h1)))
        (let [h2 (drive/commit! d h1 {"a.txt" {:whiteout true}} 0)]
          (is (= 2 (:version h2)))
          (is (= ["dir/b.txt"] (paths d h2)))
          (is (nil? (drive/stat d h2 "a.txt")))
          (is (= :whiteout-entry (code #(read-bytes d h2 "a.txt"))))
          (let [h3 (drive/commit! d h2 {"a.txt" (text "three")} 0)]
            (is (= ["a.txt" "dir/b.txt"] (paths d h3)))
            (is (= "three" (read-text d h3 "a.txt")))
            (is (= 2 (:files h3)))
            (let [h4 (drive/commit! d h3 {"dir/b.txt" {:whiteout true}} 0)]
              (is (= 1 (:files h4)))
              (is (= ["a.txt"] (paths d h4))))))))))
