(ns batch-writer
  "Child process for batch_store_test: commits batches until it is killed. Prints a CID only after its commit returned."
  (:require [awai.wnfs.batch-store :as batch] ["node:fs" :as fs] ["node:crypto" :as crypto]))
(let [store (batch/batch-store (first *command-line-args*))]
  (loop []
    (let [cids (vec (for [_ (range 4)] ((:put store) 85 (js/Uint8Array.from (crypto/randomBytes 20000)))))]
      ((:commit store))
      (fs/writeSync 1 (apply str (map #(str (.toString %) "\n") cids))))
    (recur)))
