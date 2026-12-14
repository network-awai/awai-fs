(ns runner
  (:require [cljs.test :as test]
            [awai.wnfs.model-test]
            [awai.wnfs.forest-test]
            [awai.wnfs.blocks-test]
            [awai.wnfs.wire-test]
            [awai.wnfs.ratchet-test]
            [awai.wnfs.private-node-test]
            [awai.wnfs.pack-test]
            [awai.wnfs.pack-v2-test]
            [awai.wnfs.u8-test]
            [awai.wnfs.lazy-test]
            [awai.wnfs.sha256-test]
            [awai.wnfs.batch-store-test]
            [awai.wnfs.accumulator-test]
            [awai.wnfs.dir-cache-test]
            [awai.graph.drive-test]
            [awai.graph.pool-test]
            [awai.graph.tags-test]
            [awai.graph.service-test]
            [awai.graph.saver-test]))
(defmethod test/report [:cljs.test/default :end-run-tests] [m]
  (when-not (test/successful? m) (set! (.-exitCode js/process) 1)))
(test/run-tests 'awai.wnfs.model-test 'awai.wnfs.forest-test 'awai.wnfs.blocks-test 'awai.wnfs.wire-test 'awai.wnfs.ratchet-test 'awai.wnfs.private-node-test 'awai.wnfs.pack-test 'awai.wnfs.pack-v2-test 'awai.wnfs.u8-test 'awai.wnfs.lazy-test 'awai.wnfs.sha256-test 'awai.wnfs.batch-store-test 'awai.wnfs.accumulator-test 'awai.wnfs.dir-cache-test 'awai.graph.drive-test 'awai.graph.pool-test 'awai.graph.tags-test 'awai.graph.service-test 'awai.graph.saver-test)
