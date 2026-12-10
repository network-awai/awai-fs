(ns awai.wnfs.dir-cache-test
  "AWAI-4406: remembered directories and platform byte checks refuse what they refused before."
  (:require [cljs.test :refer [deftest is testing]]
            [awai.wnfs.blocks :as b]
            [awai.wnfs.model :as m]
            [awai.wnfs.wire :as wire]
            [awai.wnfs.private-node :as pn]
            [awai.wnfs.private-tree :as tree]
            [awai.wnfs.model-test :refer [refused?]]
            ["node:fs" :as fs]))

(def setup (:setup (js->clj (js/JSON.parse (fs/readFileSync "test/corpus/ratchets-rust.json" "utf8")) :keywordize-keys true)))
(defn memory-store [blocks reads]
  (letfn [(read [cid] (swap! reads conj (.toString cid))
            (b/verify-block cid (or (get @blocks (.toString cid)) (throw (js/Error. "missing")))))]
    {:get #(vec (read %)) :get-u8 read
     :put (fn [codec bytes] (let [cid (b/cid-of codec bytes)] (swap! blocks assoc (.toString cid) (b/u8 bytes)) cid))}))
(defn sealed-tree []
  (let [blocks (atom {}) reads (atom []) store (memory-store blocks reads)
        sealed (tree/seal-tree store setup (into {} (for [i (range 5)] [["d" (str i)] (tree/byte-source [i i])])) 0)]
    {:blocks blocks :reads reads :store store :sealed sealed :access (:access sealed)
     :forest (wire/open-forest store (:forest sealed))}))
(defn read-file [{:keys [store forest access]} i] (pn/read-file store forest (pn/resolve-node store forest access ["d" (str i)])))

(deftest directories-are-read-once
  (let [{:keys [reads access] :as t} (sealed-tree)
        root (.toString (:content-cid access))]
    (doseq [i (range 5)] (is (= [i i] (read-file t i))))
    (is (= 1 (count (filter #(= root %) @reads))))
    (is (= [2 2] (read-file t 2)))))

(deftest a-remembered-directory-needs-the-same-capability
  (let [{:keys [store forest access] :as t} (sealed-tree)]
    (is (= [0 0] (read-file t 0)))
    (doseq [[what bad] {"snapshot key" (update access :snapshot-key update 0 bit-xor 1)
                        "temporal key" (update access :temporal-key update 0 bit-xor 1)
                        "label" (update access :label update 0 bit-xor 1)
                        "content" (assoc access :content-cid (b/cid-of 85 [1 2 3]))}]
      (testing what
        (is (refused? #(pn/load-node store forest bad)))
        (is (refused? #(pn/resolve-node store forest bad ["d" "0"])))))
    (testing "a snapshot-only capability still learns no header"
      (is (nil? (:header (pn/load-node store forest (dissoc access :temporal-key)))))
      (is (some? (:header (pn/load-node store forest access)))))))

(deftest damaged-nodes-are-refused-and-not-remembered
  (let [{:keys [blocks access] :as t} (sealed-tree)
        root (.toString (:content-cid access)) good (get @blocks root)]
    (doseq [bad [(let [x (js/Uint8Array.from good)] (aset x 100 (bit-xor 1 (aget x 100))) x)
                 (.subarray good 0 (dec (.-length good)))
                 (js/Uint8Array. 0)]]
      (swap! blocks assoc root bad)
      (is (refused? #(read-file t 0)))
      (is (refused? #(read-file t 0))))
    (swap! blocks assoc root good)
    (is (= [0 0] (read-file t 0)))
    (testing "authentication, not only the CID"
      (let [cipher (pn/wrap-content (:snapshot-key access) (js/Uint8Array.from #js [1 2 3]))]
        (is (m/u8? cipher))
        (is (= [1 2 3] (vec (pn/open-content (:snapshot-key access) cipher)) (pn/open-content (:snapshot-key access) (vec cipher))))
        (aset cipher 30 (bit-xor 1 (aget cipher 30)))
        (is (refused? #(pn/open-content (:snapshot-key access) cipher)))
        (is (refused? #(pn/open-content (:snapshot-key access) (.subarray cipher 0 39))))))))

(deftest only-bytes-are-bytes
  (is (= (vec (range 256)) (m/octets (vec (range 256)))))
  (is (= [] (m/octets [])))
  (doseq [bad [-1 256 1.5 js/NaN js/Infinity nil "1" "" true false :a [] [1] #js {} (js/BigInt 1) 4294967296]]
    (is (refused? #(m/octets [0 bad 255])) (pr-str bad)))
  (doseq [bad ['(1 2) #js [1 2] "ab" nil 5 (js/ArrayBuffer. 2)]]
    (is (refused? #(m/octets bad)))))
