(ns awai.wnfs.private-node-test
  (:require [cljs.test :refer [deftest is]]
            [awai.wnfs.private-node :as pn]
            [awai.wnfs.private-tree :as tree]
            [awai.wnfs.forest :as forest]
            [awai.wnfs.otehon :as host]
            [awai.wnfs.model :as m]
            [awai.wnfs.wire :as w]
            [awai.wnfs.blocks :as b]
            [awai.wnfs.model-test :refer [refused?]]
            ["node:fs" :as fs]
            ["multiformats/cid" :refer [CID]]))
(def corpus (js->clj (js/JSON.parse (fs/readFileSync "test/corpus/private-tree-rust.json" "utf8")) :keywordize-keys true))
(defn fixture []
  (let [store {:get (fn [cid] (b/verify-block cid (get (:blocks corpus) (keyword (.toString cid)))))}
        cap (get (:access corpus) (keyword "wnfs/share/temporal"))
        ref {:label (:label cap) :content-cid (.decode CID (b/u8 (:contentCid cap)))
             :temporal-key (:temporalKey cap)
             :snapshot-key (m/snapshot-key awai.wnfs.otehon/provider (:temporalKey cap))}
        forest (w/load-forest store (.parse CID (:forest corpus)))]
    [store forest ref]))
(deftest read-upstream-private-tree
  (let [[store forest ref] (fixture)
        node (pn/resolve-node store forest ref ["資料" "hello.txt"])]
    (is (= (vec (js/Buffer.from "WNFS upstream interoperability\u0000\u00ff" "latin1"))
           (pn/read-file store forest node)))
    (let [snapshot (pn/resolve-node store forest (dissoc ref :temporal-key) ["資料" "hello.txt"])]
      (is (nil? (:header snapshot)))
      (is (= (pn/read-file store forest node) (pn/read-file store forest snapshot))))))

(deftest reject-corrupt-key-and-missing-link
  (let [[store forest ref] (fixture)]
    (is (refused? #(pn/load-node store forest (update ref :snapshot-key update 0 bit-xor 1))))
    (is (refused? #(pn/resolve-node store forest ref ["missing"])))
    (is (refused? #(pn/load-node (assoc store :get (fn [_] [0])) forest ref)))))

(deftest cljc-tree-streaming-and-snapshot
  (let [memory (atom {})
        store {:get (fn [cid] (b/verify-block cid (get @memory (.toString cid))))
               :put (fn [codec bytes] (let [cid (b/cid-of codec bytes)] (swap! memory assoc (.toString cid) bytes) cid))}
        key-corpus (js->clj (js/JSON.parse (fs/readFileSync "test/corpus/ratchets-rust.json" "utf8")) :keywordize-keys true)
        data (vec (repeat (+ m/max-plaintext-block 17) 77))
        sealed (tree/seal-tree store (:setup key-corpus)
                              {["資料" "hello.txt"] (tree/byte-source data)
                               ["empty.txt"] (tree/byte-source [])} 0)
        loaded (w/load-forest store (:forest sealed))
        file (pn/resolve-node store loaded (:access sealed) ["資料" "hello.txt"])
        snapshot (pn/resolve-node store loaded (dissoc (:access sealed) :temporal-key) ["資料" "hello.txt"])]
    (is (= data (pn/read-file store loaded file)))
    (is (= data (pn/read-file store loaded snapshot)))
    (is (nil? (:header snapshot)))
    (is (= [] (pn/read-file store loaded (pn/resolve-node store loaded (:access sealed) ["empty.txt"]))))))

(deftest fresh-root-does-not-grant-old-capability
  (let [memory (atom {})
        store {:get (fn [cid] (b/verify-block cid (get @memory (.toString cid))))
               :put (fn [codec bytes] (let [cid (b/cid-of codec bytes)] (swap! memory assoc (.toString cid) bytes) cid))}
        setup (:setup (js->clj (js/JSON.parse (fs/readFileSync "test/corpus/ratchets-rust.json" "utf8")) :keywordize-keys true))
        old (tree/seal-tree store setup {["a.txt"] (tree/byte-source [1 2 3])} 0)
        new (tree/seal-tree store setup {["a.txt"] (tree/byte-source [4 5 6])} 1)
        forest (w/load-forest store (:forest new))]
    (is (refused? #(pn/resolve-node store forest (:access old) ["a.txt"])))
    (is (= [4 5 6] (pn/read-file store forest (pn/resolve-node store forest (:access new) ["a.txt"]))))))

(deftest private-codec-rejection-controls
  (let [[source loaded ref] (fixture)
        original (pn/load-node source loaded ref)
        tree-records (forest/records (:tree loaded))
        group (forest/lookup-hash host/hash-label (:tree loaded) (:label ref))
        header-cid (.-headerCid (:body original))
        try-body
        (fn [mutate]
          (let [body (b/decode (pn/open-content (:snapshot-key ref) ((:get source) (:content-cid ref))))
                _ (mutate body)
                cipher (pn/wrap-content (:snapshot-key ref) (b/encode body))
                cid (b/cid-of 85 cipher)
                records (mapv (fn [[name values]]
                                (if (= name (:name group))
                                  [name [(vec (.-bytes header-cid)) (vec (.-bytes cid))]]
                                  [name values])) tree-records)
                loaded (assoc loaded :tree (forest/build host/hash-label (:modulus loaded) records))
                store {:get (fn [key] (if (.equals key cid) cipher ((:get source) key)))}]
            (try (pn/load-node store loaded (assoc ref :content-cid cid)) nil
                 (catch :default e (:code (ex-data e))))))]
    (is (= :unsupported-private-version
           (try-body #(aset (aget % "wnfs/priv/dir") "version" "0.2.0"))))
    (is (= :unknown-private-variant
           (try-body #(aset % "wnfs/priv/file" #js {}))))
    (is (= :unreachable-header
           (try-body #(aset (aget % "wnfs/priv/dir") "headerCid" (b/cid-of 85 [1 2 3])))))))
