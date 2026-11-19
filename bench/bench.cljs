(ns bench
  "AWAI-3369 P0: isolated micro-measurements of the existing wnfs-cljc primitives.
  Synthetic RSA-sized modulus (random, no private factors, no keys). Not a product path,
  not a security setup, not a performance acceptance threshold."
  (:require [awai.wnfs.accumulator :as a]
            [awai.wnfs.otehon :as h]
            [awai.wnfs.private-node :as pn]
            [awai.wnfs.blocks :as b]
            [awai.wnfs.forest :as f]
            ["node:crypto" :as crypto]
            ["node:os" :as os]))

(defn now [] (js/Number (js/process.hrtime.bigint)))
(defn ms-since [t0] (/ (- (now) t0) 1e6))
(defn stats [xs]
  (let [s (vec (sort xs)) n (count s)
        mean (/ (reduce + s) n)
        q (fn [p] (nth s (min (dec n) (int (* p n)))))]
    {:n n :mean (.toFixed mean 3) :p50 (.toFixed (q 0.5) 3) :p95 (.toFixed (q 0.95) 3) :max (.toFixed (last s) 3)}))
(defn rnd [n] (vec (crypto/randomBytes n)))
(defn mk-modulus [] (let [m (rnd 256)] (-> m (assoc 0 (bit-or (first m) 128)) (assoc 255 (bit-or (last m) 1)))))
(defn mk-state [modulus] (let [u (rnd 256)] (-> u (assoc 0 (bit-and (first u) 63)) (assoc 255 (bit-or (last u) 1)))))
(defn report [label m] (println (str label " " (pr-str m))))

(def modulus (mk-modulus))
(def base (mk-state modulus))
(def reps (js/parseInt (or (aget js/process.env "BENCH_N") "1000")))

(println (str "HOST " (pr-str {:node js/process.version :platform js/process.platform :arch js/process.arch
                               :cpu (.-model (aget (os/cpus) 0)) :cores (count (os/cpus)) :reps reps})))

;; B1 hash-to-prime (blake3 derive-key + node checkPrimeSync(64 checks)), counter distribution
(let [times (atom []) counters (atom [])]
  (dotimes [_ reps]
    (let [k (rnd 32) t0 (now) r (a/hash-prime h/provider "wnfs/1.0/segment derivation for file block" (into k (rnd 8)) 32)]
      (swap! times conj (ms-since t0)) (swap! counters conj (:counter r))))
  (report "B1 hash-to-prime ms" (stats @times))
  (report "B1 prime counter" (stats @counters)))

;; B2 accumulate (2048-bit modular exponentiation, 256-bit exponent) with a pre-found prime
(let [els (vec (repeatedly 200 #(a/random-element))) times (atom [])]
  (dotimes [i reps]
    (let [e (nth els (mod i 200)) t0 (now)] (a/accumulate modulus base e) (swap! times conj (ms-since t0))))
  (report "B2 accumulate ms" (stats @times)))

;; B3 per-block label = shard-name (hash-to-prime + accumulate)
(let [times (atom [])]
  (dotimes [i reps]
    (let [t0 (now)] (pn/shard-name modulus base (rnd 32) i) (swap! times conj (ms-since t0))))
  (let [s (stats @times) mean (js/parseFloat (:mean s))]
    (report "B3 shard-name (per-block label) ms" s)
    (println (str "B3 projection (mean, single thread): 4096 blocks " (.toFixed (/ (* mean 4096) 1000) 1) " s; 262144 blocks(64GiB) "
                  (.toFixed (/ (* mean 262144) 1000) 0) " s"))))

;; B4 seal one full external block (existing vec-based API)
(let [shape {:block-size 262104 :block-count 4096} key (h/random-key) times (atom [])]
  (dotimes [i (min reps 100)]
    (let [pt (rnd 262104) t0 (now)] (h/seal-block key pt shape (mod i 4096)) (swap! times conj (ms-since t0))))
  (let [s (stats @times) mean (js/parseFloat (:mean s))]
    (report "B4 seal-block 262104B ms" s)
    (println (str "B4 throughput MiB/s (mean) " (.toFixed (/ (/ 262104 1048576) (/ mean 1000)) 1)))))

;; B5 CID of a 262144-byte block (sha256 or blake3 per code 85 raw)
(let [times (atom [])]
  (dotimes [_ (min reps 200)]
    (let [bytes (rnd 262144) t0 (now)] (b/cid-of 85 bytes :blake3) (swap! times conj (ms-since t0))))
  (let [s (stats @times) mean (js/parseFloat (:mean s))]
    (report "B5 cid-of 262144B ms" s)
    (println (str "B5 throughput MiB/s (mean) " (.toFixed (/ (/ 262144 1048576) (/ mean 1000)) 1)))))

;; B4u/B5u the same operations with Uint8Array payloads (the fast path added by AWAI-3378)
(let [shape {:block-size 262104 :block-count 4096} key (h/random-key) t4 (atom []) t5 (atom [])]
  (dotimes [i 100]
    (let [pt (js/Uint8Array.from (crypto/randomBytes 262104)) t0 (now)] (h/seal-block key pt shape (mod i 4096)) (swap! t4 conj (ms-since t0))))
  (let [t6 (atom [])]
    (dotimes [_ 100]
      (let [blk (js/Uint8Array.from (crypto/randomBytes 262144)) t0 (now)] (b/cid-of 85 blk :blake3) (swap! t5 conj (ms-since t0)))
      (let [blk (js/Uint8Array.from (crypto/randomBytes 262144)) t0 (now)] (b/cid-of 85 blk :sha256) (swap! t6 conj (ms-since t0))))
    (let [s (stats @t6) mean (js/parseFloat (:mean s))]
      (report "B5s cid-of 262144B :sha256 (Uint8Array) ms" s)
      (println (str "B5s cid-of :sha256 MiB/s (mean) " (.toFixed (/ (/ 262144 1048576) (/ mean 1000)) 1)))))
  (doseq [[l xs mb] [["B4u seal-block 262104B (Uint8Array)" @t4 262104] ["B5u cid-of 262144B (Uint8Array)" @t5 262144]]]
    (let [s (stats xs) mean (js/parseFloat (:mean s))]
      (report (str l " ms") s)
      (println (str l " MiB/s (mean) " (.toFixed (/ (/ mb 1048576) (/ mean 1000)) 1))))))

;; B6 forest build (HAMT, hash-label) for N records of one CID each; heap before/after
(doseq [n [1000 4000 10000]]
  (let [cid (vec (.-bytes (b/cid-of 85 (rnd 64))))
        records (vec (for [_ (range n)] [(mk-state modulus) [cid]]))
        _ (when (aget js/global "gc") (js/global.gc))
        h0 (.-heapUsed (js/process.memoryUsage)) t0 (now)
        tree (f/build h/hash-label modulus records)
        dt (ms-since t0) h1 (.-heapUsed (js/process.memoryUsage))]
    (println (str "B6 forest-build n=" n " ms " (.toFixed dt 1) " heapDeltaMiB " (.toFixed (/ (- h1 h0) 1048576) 1)
                  (when-not tree " (nil)")))))

;; B7 reference: the same primitives on raw Uint8Array (no vec conversion), to separate algorithm cost from representation cost
(let [chacha (js/require "@noble/ciphers/chacha") blake (js/require "@noble/hashes/blake3")
      key (js/Uint8Array.from (crypto/randomBytes 32)) nonce (js/Uint8Array.from (crypto/randomBytes 24))
      pt (js/Uint8Array.from (crypto/randomBytes 262104)) blk (js/Uint8Array.from (crypto/randomBytes 262144))
      t-seal (atom []) t-b3 (atom []) t-sha (atom [])]
  (dotimes [_ 100]
    (let [t0 (now)] (.encrypt (.xchacha20poly1305 chacha key nonce) pt) (swap! t-seal conj (ms-since t0)))
    (let [t0 (now)] (.blake3 blake blk) (swap! t-b3 conj (ms-since t0)))
    (let [t0 (now)] (.digest (.update (crypto/createHash "sha256") blk)) (swap! t-sha conj (ms-since t0))))
  (doseq [[l xs mb] [["B7 raw xchacha20poly1305 seal 262104B" @t-seal 262104] ["B7 raw blake3 262144B" @t-b3 262144] ["B7 raw sha256 262144B" @t-sha 262144]]]
    (let [s (stats xs) mean (js/parseFloat (:mean s))]
      (report (str l " ms") s)
      (println (str l " MiB/s (mean) " (.toFixed (/ (/ mb 1048576) (/ mean 1000)) 0))))))
(println "DONE")
