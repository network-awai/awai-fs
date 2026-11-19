(ns awai.wnfs.blocks-test
  (:require [cljs.test :refer [deftest is]]
            [awai.wnfs.blocks :as b]
            [awai.wnfs.model-test :refer [refused?]]
            ["node:fs" :as fs]
            ["node:path" :as path]))

(deftest persistent-ciphertext-refusals
  (let [base (path/resolve "../../.agent-output/wnfs-unit")
        _ (fs/mkdirSync base #js {:recursive true})
        root (fs/mkdtempSync (path/join base "blocks-"))
        store (b/disk-store root)
        bytes (vec (range 100))
        cid ((:put store) 85 bytes)
        file (path/join root (.toString cid))]
    (is (= bytes ((:get (b/disk-store root)) cid)))
    (is (= (.toString cid) (.toString ((:put store) 85 bytes))))
    (fs/writeFileSync file (b/u8 (assoc bytes 3 255)))
    (is (refused? #((:get store) cid)))
    (is (refused? #((:put store) 85 bytes)))
    (fs/unlinkSync file)
    (is (refused? #((:get store) cid)))
    (fs/symlinkSync "../missing" file)
    (is (refused? #((:get store) cid)))))

(deftest canonical-cbor-and-cid
  (let [object #js {:structure "hamt" :version "0.1.0"}
        bytes (b/encode object)]
    (is (= bytes (b/encode (b/decode bytes))))
    (is (= bytes (b/verify-block (b/cid-of 113 bytes) bytes))))
  (is (refused? #(b/decode [24 1]))) ; non-minimal integer encoding
  (is (refused? #(b/cid-of 85 (vec (repeat 262145 0)))))
  (is (refused? #(b/cid-of 112 [1 2]))))
