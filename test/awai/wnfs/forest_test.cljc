(ns awai.wnfs.forest-test
  (:require [cljs.test :refer [deftest is]]
            [awai.wnfs.forest :as f]
            [awai.wnfs.otehon :as host]
            [awai.wnfs.model-test :refer [refused?]]))
(def modulus (vec (repeat 256 255)))
(defn name-of [n] (assoc (vec (repeat 256 0)) 254 (quot n 256) 255 (mod n 256)))
(defn cid [n] (into [1 85 30 32] (assoc (vec (repeat 32 0)) 31 n)))

(deftest nibble-and-sparse-index
  (let [hash (into [241] (repeat 31 0))]
    (is (= 15 (f/nibble hash 0)))
    (is (= 1 (f/nibble hash 1))))
  (is (= 0 (f/sparse-index [2 128] 1)))
  (is (= 1 (f/sparse-index [2 128] 15)))
  (is (nil? (f/sparse-index [2 128] 3))))

(deftest sets-and-labels
  (is (= [(cid 1) (cid 2)] (f/cid-set [(cid 2) (cid 1) (cid 1)])))
  (doseq [cids [[] [(cid 1) (cid 1)] [(cid 2) (cid 1)] [[1 85]]]]
    (is (refused? #(f/admit-cid-set cids))))
  (is (refused? #(f/label modulus (vec (repeat 256 0)))))
  (is (refused? #(f/label modulus modulus))))

(deftest deterministic-multimap
  (let [records (mapv (fn [n] [(name-of n) [(cid (mod n 256))]]) (range 1 500))
        a (f/build host/hash-label modulus records)
        b (f/build host/hash-label modulus (vec (reverse records)))]
    (is (= a b))
    (doseq [[name cids] records] (is (= cids (f/lookup host/hash-label a name))))
    (is (nil? (f/lookup host/hash-label a (name-of 999))))))

(deftest union-and-collision-bound
  (let [name (name-of 7)
        tree (f/build host/hash-label modulus [[name [(cid 2)]] [name [(cid 1)]]])]
    (is (= [(cid 1) (cid 2)] (f/lookup host/hash-label tree name))))
  (let [constant-hash (fn [_] (vec (repeat 32 0)))
        records (mapv (fn [i] [(name-of i) [(cid i)]]) (range 1 5))]
    (is (refused? #(f/build constant-hash modulus records)))))
