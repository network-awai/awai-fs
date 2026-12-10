(ns profile
  "AWAI-4395 (F0): where seal / read time goes. Not a product path; no product code is changed.
  Wraps the hot functions and node:fs calls with an exclusive (self-time) timer, so nested work is counted once.
    nbb -cp src:bench bench/profile.cljs gen  <file> <bytes>
    nbb -cp src:bench bench/profile.cljs seal <disk> <store-dir> <state.json> file  <source>
    nbb -cp src:bench bench/profile.cljs seal <disk> <store-dir> <state.json> small <count> <bytes-each>
    nbb -cp src:bench bench/profile.cljs read <disk> <store-dir> <state.json>
  Prints one JSON line. All data is synthetic; the accumulator setup is the public test corpus."
  (:require [profile-timer :refer [now self calls state charge! timed]] ; first: it patches node:fs
            [awai.wnfs.blocks :as b] [awai.wnfs.batch-store :as batch] [awai.wnfs.wire :as wire] [awai.wnfs.private-tree :as tree]
            [awai.wnfs.private-node :as pn] [awai.wnfs.model :as m] [awai.wnfs.otehon :as h]
            [awai.wnfs.accumulator :as a] [awai.wnfs.keywrap :as kw]
            ["multiformats/cid" :refer [CID]]
            ["node:fs" :as fs] ["node:crypto" :as crypto] ["node:os" :as os]))

(defn with-profile [f]
  (with-redefs [pn/shard-name (timed "label" pn/shard-name) pn/revision-name (timed "label" pn/revision-name)
                a/hash-prime (timed "label" a/hash-prime) a/accumulate (timed "label" a/accumulate)
                a/accumulate-hash (timed "label" a/accumulate-hash)
                a/random-element (timed "label" a/random-element)
                h/seal-block (timed "crypto" h/seal-block) m/open-external (timed "crypto" m/open-external)
                pn/wrap-content (timed "crypto" pn/wrap-content) pn/open-content (timed "crypto" pn/open-content)
                kw/wrap-key (timed "crypto" kw/wrap-key) kw/unwrap-key (timed "crypto" kw/unwrap-key)
                b/cid-of (timed "block-hash" b/cid-of) b/verify-block (timed "block-hash" b/verify-block)
                wire/store-forest (timed "hamt" wire/store-forest) wire/open-forest (timed "hamt" wire/open-forest)
                pn/lookup-hash (timed "hamt" pn/lookup-hash) pn/lookup-label (timed "hamt" pn/lookup-label)]
    (f)))

(defn make-store [kind dir]
  (case kind "disk" (b/disk-store dir) "batch" (batch/batch-store dir)))
(defn finish! [store] (when-let [f (:commit store)] (f)) (when-let [f (:close store)] (f)))

(defn report [stage extra load0 cpu0 t0]
  (charge!)
  (let [wall (/ (- (now) t0) 1e6) cpu (js/process.cpuUsage cpu0) ru (js/process.resourceUsage)]
    (println (js/JSON.stringify
              (js/Object.assign
               #js {:stage stage :wallMs (js/Math.round wall) :userMs (js/Math.round (/ (.-user cpu) 1000))
                    :sysMs (js/Math.round (/ (.-system cpu) 1000)) :maxRssMiB (js/Math.round (/ (.-maxRSS ru) 1024))
                    :load1Start load0 :load1End (aget (os/loadavg) 0)
                    :selfMs (js/Object.fromEntries (.map (js/Object.entries self) (fn [e] #js [(aget e 0) (js/Math.round (/ (aget e 1) 1e6))])))
                    :calls calls}
               extra)))))

(defn gen! [file size]
  (let [fd (fs/openSync file "wx") c (crypto/createCipheriv "aes-256-ctr" (js/Buffer.alloc 32 7) (js/Buffer.alloc 16))
        chunk (js/Buffer.alloc 4194304)]
    (loop [left size]
      (when (pos? left)
        (let [n (min left 4194304)] (fs/writeSync fd (.update c (.subarray chunk 0 n))) (recur (- left n)))))
    (fs/closeSync fd)))

(def setup (:setup (js->clj (js/JSON.parse (fs/readFileSync "test/corpus/ratchets-rust.json" "utf8")) :keywordize-keys true)))

(defn seal [kind dir state-file source-kind x y]
  (let [file? (= source-kind "file")
        files (if file?
                {["big.bin"] (tree/file-source x)}
                (into {} (for [i (range (js/parseInt x))]
                           [["d" (str "f" i)] (tree/u8-source (js/Uint8Array.from (crypto/randomBytes (js/parseInt y))))])))
        bytes (reduce + (map :size (vals files)))
        load0 (aget (os/loadavg) 0)
        store (make-store kind dir) cpu0 (js/process.cpuUsage) t0 (now)]
    (set! (.-mark state) t0)
    (let [sealed (try (with-profile #(let [r (tree/seal-tree store setup files 0)] (finish! store) r))
                      (catch :default e {:refused (or (some-> (ex-data e) pr-str) (.-message e))}))]
      (if (:refused sealed)
        (println (js/JSON.stringify #js {:stage "seal" :refused (:refused sealed) :files (count files)}))
        (do
          (report "seal" #js {:store kind :bytes bytes :files (count files)} load0 cpu0 t0)
          (fs/writeFileSync state-file
                            (js/JSON.stringify #js {:forest (.toString (:forest sealed)) :access (tree/access-json (:access sealed))
                                                    :file file? :files (count files)})))))))

(defn read-back [kind dir state-file]
  (let [st (js/JSON.parse (fs/readFileSync state-file "utf8")) load0 (aget (os/loadavg) 0)
        store (make-store kind dir) hash (.createHash crypto "sha256") total (atom 0)
        paths (if (.-file st) [["big.bin"]] (for [i (range (.-files st))] ["d" (str "f" i)]))
        cpu0 (js/process.cpuUsage) t0 (now)]
    (set! (.-mark state) t0)
    (with-profile
      #(let [forest (wire/open-forest store (.parse CID (.-forest st))) access (tree/load-access (.-access st))]
         (doseq [p paths]
           (pn/stream-file store forest (pn/resolve-node store forest access p)
                           (fn [part] (.update hash (b/u8 part)) (swap! total + (m/blen part)))))))
    (report "read" #js {:store kind :bytes @total :sha256 (.digest hash "hex")} load0 cpu0 t0)))

(let [[cmd p q r s t u] (vec *command-line-args*)]
  (case cmd
    "gen" (gen! p (js/parseInt q))
    "seal" (seal p q r s t u)
    "read" (read-back p q r)))
