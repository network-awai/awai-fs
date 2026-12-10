(ns graph
  "AWAI-4398: awai-graph-v1 speed. One JSON line. nbb -cp src:bench bench/graph.cljs <stage> <dir> ...
    seal <dir> file <source> | small <count> <bytes-each>      read <dir>      update <dir> <times>"
  (:require [awai.graph.drive :as drive] [awai.wnfs.batch-store :as batch] [awai.wnfs.private-tree :as tree]
            ["node:fs" :as fs] ["node:crypto" :as crypto] ["node:os" :as os]
            [awai.graph.pool :as pool] ["node:worker_threads" :as wt]))
(def now #(js/performance.now))
(defn out [m] (println (js/JSON.stringify (clj->js (assoc m :load1 (first (os/loadavg)) :rssMiB (js/Math.round (/ (.-maxRSS (js/process.resourceUsage)) 1024)))))))
(defn random-source [n] (tree/u8-source (js/Uint8Array.from (crypto/randomBytes n))))
(def threads (js/parseInt (or js/process.env.AWAI_THREADS "8")))
;; A thread loads whatever this process was started from: nbb with the worker file, or the compiled file itself.
(defn spawn [data]
  (let [nbb? (seq *command-line-args*)]
    (wt/Worker. (aget js/process.argv 1) (if nbb? #js {:workerData data :argv #js ["-cp" "src" "src/awai/graph/worker.cljs"]} #js {:workerData data}))))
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
