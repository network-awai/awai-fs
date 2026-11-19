(ns awai.wnfs.pack-test
  (:require [cljs.test :refer [deftest is]]
            [awai.wnfs.pack :as pack]
            [awai.wnfs.blocks :as b]
            [awai.wnfs.wire :as wire]
            [awai.wnfs.private-tree :as tree]
            [awai.wnfs.private-node :as pn]
            [awai.wnfs.model-test :refer [refused?]]
            ["node:fs" :as fs]
            ["node:path" :as path]
            ["multiformats/cid" :refer [CID]]))
(deftest ciphertext-car-no-local-block-cache
  (let [base (path/resolve "../../.agent-output/wnfs-pack-tests")
        _ (fs/mkdirSync base #js {:recursive true})
        root (fs/mkdtempSync (path/join base "case-"))
        loose (path/join root "loose")
        store (b/disk-store loose)
        setup (:setup (js->clj (js/JSON.parse (fs/readFileSync "test/corpus/ratchets-rust.json" "utf8")) :keywordize-keys true))
        data (vec (repeat 12000 42))
        sealed (tree/seal-tree store setup {["資料" "hello.txt"] (tree/byte-source data)} 0)
        cids (mapv #(.parse CID %) (fs/readdirSync loose))
        target (path/join root "ciphertext.car")]
    (pack/write-pack! store cids (:forest sealed) target)
    ;; Only this fixture's loose block directory is removed, not a live cache.
    (fs/rmSync loose #js {:recursive true})
    (let [packed (pack/open-pack target (:forest sealed))]
      (try
        (let [forest (wire/load-forest packed (:forest sealed))
              file (pn/resolve-node packed forest (:access sealed) ["資料" "hello.txt"])]
          (is (= data (pn/read-file packed forest file)))
          (is (= (set (map #(.toString %) cids)) (set (map #(.toString %) (:cids packed))))))
        (finally ((:close packed)))))
    (is (refused? #(pack/open-pack target (b/cid-of 113 [0]))))
    (fs/appendFileSync target (b/u8 [1]))
    (is (refused? #(pack/open-pack target (:forest sealed))))))

(deftest interrupted-write-does-not-publish-pack
  (let [base (path/resolve "../../.agent-output/wnfs-pack-tests")
        _ (fs/mkdirSync base #js {:recursive true})
        root (fs/mkdtempSync (path/join base "fault-"))
        bytes [1 2 3] cid (b/cid-of 113 bytes)
        target (path/join root "failed.car")
        store {:get (fn [_] (throw (js/Error. "injected read failure")))}]
    (is (refused? #(pack/write-pack! store [cid] cid target)))
    (is (false? (fs/existsSync target)))
    (is (= [] (vec (fs/readdirSync root))))
    (fs/writeFileSync target "preserve existing data")
    (is (refused? #(pack/write-pack! {:get (fn [_] bytes)} [cid] cid target)))
    (is (= "preserve existing data" (fs/readFileSync target "utf8")))))
