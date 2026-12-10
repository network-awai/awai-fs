(ns graph
  "AWAI-4398: awai-graph-v1 speed. One JSON line. nbb -cp src:bench bench/graph.cljs <stage> <dir> ...
    seal <dir> file <source> | small <count> <bytes-each>      read <dir>      update <dir> <times>"
  (:require [awai.graph.drive :as drive] [awai.wnfs.batch-store :as batch] [awai.wnfs.private-tree :as tree] [awai.wnfs.model :as m]
            ["node:fs" :as fs] ["node:path" :as path] ["node:crypto" :as crypto] ["node:os" :as os]
            [awai.graph.pool :as pool] [awai.graph.tags :as tags] ["node:worker_threads" :as wt]))
(def now #(js/performance.now))
(defn out [m] (println (js/JSON.stringify (clj->js (assoc m :load1 (first (os/loadavg)) :rssMiB (js/Math.round (/ (.-maxRSS (js/process.resourceUsage)) 1024)))))))
;; A directory as files: path -> file name. Sizes and times come from stat, so unchanged files are not read.
(defn walk [dir under visit]
  (doseq [entry (fs/readdirSync dir #js {:withFileTypes true})]
    (let [file (str dir "/" (.-name entry)) name (if (= under "") (.-name entry) (str under "/" (.-name entry)))]
      (cond (.isDirectory entry) (walk file name visit) (.isFile entry) (visit name file)))))
;; Opened only while it is read, and never more than one at a time.
(defn lazy-source [file size mtime]
  (let [opened (atom nil)]
    {:size size :mtime mtime :file file
     :read-block (fn [i]
                   (let [source (or @opened (reset! opened (tree/file-source file)))
                         _ (when-not (= size (:size source)) (throw (js/Error. "file changed")))
                         data ((:read-block source) i)]
                     (when (= i (dec (js/Math.ceil (/ size m/max-plaintext-block)))) ((:close source)) (reset! opened nil))
                     data))}))
(defn changed [d head dir]
  (let [saved (js/Map.) changes (volatile! (transient {}))]
    (when head (drive/each-file d head (fn [p size mtime] (.set saved p #js [size mtime]))))
    (walk (path/resolve dir) ""
          (fn [name file]
            (let [stat (fs/statSync file) mtime (js/Math.floor (.-mtimeMs stat)) old (.get saved name)]
              (when old (.delete saved name))
              (when-not (and old (= mtime (aget old 1)) (= (.-size stat) (aget old 0)))
                (vswap! changes assoc! name (lazy-source file (.-size stat) mtime))))))
    (.forEach saved (fn [_ name] (vswap! changes assoc! name nil)))
    (persistent! @changes)))
(defn random-source [n] (tree/u8-source (js/Uint8Array.from (crypto/randomBytes n))))
(def threads (js/parseInt (or js/process.env.AWAI_THREADS "4")))
;; A thread loads whatever this process was started from: nbb with the worker file, or the compiled file itself.
(defn spawn [data]
  (let [nbb? (seq *command-line-args*)]
    (wt/Worker. (aget js/process.argv 1) (if nbb? #js {:workerData data :argv #js ["-cp" "src" "src/awai/graph/worker.cljs"]} #js {:workerData data :execArgv #js []}))))
(defn run [[stage dir kind x y]]
 (let [
      _ (fs/mkdirSync dir #js {:recursive true})
      t-open (now)
      store (batch/batch-store (str dir "/blocks"))
      d (drive/open-drive store dir (js/Uint8Array.from (js/Buffer.alloc 32 9)) (if (pos? threads) {:spawn spawn :threads threads} {}))
      open-ms (- (now) t-open)]
  (case stage
    "seal" (let [changes (if (= kind "file") {"big.bin" (tree/file-source x)}
                             (into {} (for [i (range (js/parseInt x))] [(str "d" (mod i 100) "/f" i) (random-source (js/parseInt y))])))
                 t (now) head (drive/commit! d (drive/head d) changes 0) ms (- (now) t)]
             (out {:stage "graph-seal" :bytes (reduce + (map :size (vals changes))) :files (:files head) :ms ms}))
    "save-dir" (let [head (drive/head d) _ (when-not head (drive/start-threads! d)) changes (changed d head kind)]
                 (when (seq changes) (drive/commit! d head changes 0))
                 (out {:stage "graph-save-dir" :changed (count changes)}))
    ;; One file the caller knows has changed.
    "save-file" (let [file (path/join kind x) stat (fs/statSync file)]
                  (drive/commit! d (drive/head d) {x (lazy-source file (.-size stat) (js/Math.floor (.-mtimeMs stat)))} 0)
                  (out {:stage "graph-save-file"}))
    "restore-dir" (let [head (drive/head d)]
                    (doseq [{name :path} (drive/files d head)]
                      (let [file (path/join kind name) _ (fs/mkdirSync (path/dirname file) #js {:recursive true}) fd (fs/openSync file "wx")]
                        (drive/read-file d head name (fn [part] (fs/writeSync fd part)))
                        (fs/closeSync fd)))
                    (out {:stage "graph-restore-dir" :files (:files head)}))
    ;; Tags every file of a saved drive: one of 1,000 rare tags, one of 10 common ones, and one that all have.
    "tag" (let [head (drive/head d) paths (vec (map :path (drive/files d head)))
                ops (into [] (mapcat (fn [p i] [[p (str "rare" (mod i 1000)) true] [p (str "common" (mod i 10)) true] [p "all" true]]) paths (range)))
                t (now)]
            (drive/commit! d head {} 2 {:tags ops})
            (out {:stage "graph-tag" :files (count paths) :operations (count ops) :ms (- (now) t)}))
    "search" (let [head (drive/head d) t (now) idx (tags/open-index)
                   _ (tags/sync-index! idx (:ctx d) (:tags head))
                   rebuild-ms (- (now) t)
                   queries {:rare #(hash-map :all [(str "rare" (rand-int 1000))])
                            :common #(hash-map :all [(str "common" (rand-int 10)) "all"])
                            :without #(hash-map :all ["all"] :none [(str "common" (rand-int 10))] :dir (str "d" (rand-int 100)))
                            :empty (fn [] {:all [(str "common" (rand-int 5)) (str "common" (+ 5 (rand-int 5)))]})}]
               (doseq [[kind query] queries]
                 (let [times (sort (for [_ (range 200)] (let [q (query) t (now)] (tags/search idx q) (- (now) t))))]
                   (out {:stage "graph-search" :kind kind :files (:files head) :n 200 :rebuildMs rebuild-ms
                         :p50ms (nth times 100) :p95ms (nth times 190) :maxMs (last times)}))))
    "read" (let [t (now) head (drive/head d) hash (crypto/createHash "sha256") total (atom 0)]
             (doseq [f (drive/files d head)] (drive/read-file d head (:path f) (fn [part] (swap! total + (.-length part)) (.update hash part))))
             (out {:stage "graph-read" :bytes @total :files (:files head) :ms (- (now) t) :openMs open-ms :sha256 (.digest hash "hex")}))
    "update" (let [head (atom (drive/head d))
                   paths (vec (map :path (drive/files d @head)))
                   times (sort (for [_ (range (js/parseInt kind))]
                                 (let [source (random-source 4096) p (rand-nth paths) t (now)]
                                   (reset! head (drive/commit! d @head {p source} 1)) (- (now) t))))]
               (out {:stage "graph-update" :files (:files @head) :n (count times) :openMs open-ms
                     :p50ms (nth times (quot (count times) 2)) :p95ms (nth times (int (* 0.95 (count times)))) :maxMs (last times)})))))
(defn main [] (if (aget wt "isMainThread") (run (drop 2 js/process.argv)) (pool/work! (aget wt "workerData")))) ; compiled
(when (seq *command-line-args*) (run *command-line-args*)) ; nbb
