(ns awai.graph.worker
  "Thread entry point under nbb. See `awai.graph.pool`."
  (:require [awai.graph.pool :as pool]
            ["node:worker_threads" :as wt]))
(when-not (aget wt "isMainThread") (pool/work! (aget wt "workerData")))
