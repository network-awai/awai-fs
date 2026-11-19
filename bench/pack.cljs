(ns pack-bench
  "AWAI-3369: CARv1 pack write / open (index scan) / per-block get for several pack sizes, Uint8Array path.
  Random 262144-byte raw blocks in a disk store; first block is the pack root. Not a product path."
  (:require [awai.wnfs.blocks :as b] [awai.wnfs.pack :as pack]
            ["node:fs" :as fs] ["node:path" :as path] ["node:crypto" :as crypto]))
(defn now [] (js/Number (js/process.hrtime.bigint)))
(defn ms [t0] (/ (- (now) t0) 1e6))
(let [dir (first *command-line-args*)
      store (b/disk-store (path/join dir "loose"))
      blocks 960
      cids (vec (for [_ (range blocks)] ((:put store) 85 (js/Uint8Array.from (crypto/randomBytes 262144)))))]
  (println (str "HOST node " js/process.version " " js/process.arch " blocks-in-store " blocks " x 262144 bytes"))
  (doseq [n [32 128 480 960]]   ; ~8 / 32 / 120 / 240 MiB of 256 KiB blocks (pack bound is 256 MiB)
    (let [sub (subvec cids 0 n) target (path/join dir (str "pack-" n ".car"))
          t0 (now) r (pack/write-pack! store sub (first sub) target) w (ms t0)
          t1 (now) p (pack/open-pack target (first sub)) o (ms t1)
          t2 (now) _ (doseq [c (take 32 (shuffle sub))] ((:get-u8 p) c)) g (/ (ms t2) 32)]
      ((:close p))
      (println (str "pack blocks=" n " MiB=" (.toFixed (/ (:bytes r) 1048576) 1)
                    " write-ms=" (.toFixed w 0) " (" (.toFixed (/ (/ (:bytes r) 1048576) (/ w 1000)) 1) " MiB/s)"
                    " open+index-ms=" (.toFixed o 0) " get-u8-ms/block=" (.toFixed g 2))))))
