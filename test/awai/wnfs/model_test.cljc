(ns awai.wnfs.model-test
  (:require [cljs.test :refer [deftest is testing]]
            [awai.wnfs.model :as m]
            [awai.wnfs.otehon :as host]
            ["node:fs" :as fs]))

(def corpus (js->clj (js/JSON.parse (fs/readFileSync "test/corpus/external-rust.json" "utf8")) :keywordize-keys true))
(def shape {:block-size (count (:plaintext corpus)) :block-count 1})
(defn refused? [f] (try (f) false (catch :default _ true)))

(deftest rust-independent-vector
  (is (= (:snapshot corpus) (m/snapshot-key host/provider (:temporal corpus))))
  (is (= (:sealed corpus) (m/seal-external host/provider (:snapshot corpus) (:nonce corpus) (:plaintext corpus) shape 0)))
  (is (= (:plaintext corpus) (m/open-external host/provider (:snapshot corpus) (:sealed corpus) shape 0))))

(deftest authenticated-refusals
  (doseq [index (range (count (:sealed corpus)))]
    (let [changed (update (:sealed corpus) index bit-xor 1)]
      (is (refused? #(m/open-external host/provider (:snapshot corpus) changed shape 0)))))
  (is (refused? #(m/open-external host/provider (update (:snapshot corpus) 0 bit-xor 1) (:sealed corpus) shape 0)))
  (doseq [n [0 1 23 24 39 40 41]]
    (is (refused? #(m/open-external host/provider (:snapshot corpus) (vec (repeat n 0)) shape 0)))))

(deftest bounds-and-final-block
  (doseq [bad [-1 0 262105 1.5 js/NaN js/Infinity "18"]]
    (is (refused? #(m/external-shape {:block-size bad :block-count 1}))))
  (doseq [bad [-1 0 1.5 js/NaN 9007199254740992]]
    (is (refused? #(m/external-shape {:block-size 18 :block-count bad}))))
  (doseq [nonce-size [0 12 23 25]]
    (is (refused? #(m/seal-external host/provider (:snapshot corpus) (vec (repeat nonce-size 0)) (:plaintext corpus) shape 0))))
  (is (refused? #(m/snapshot-key host/provider (vec (repeat 31 0)))))
  (is (refused? #(m/octets [0 -1 256])))
  (is (refused? #(m/block-length {:block-size 18 :block-count 2} 0 17)))
  (is (nil? (m/block-length {:block-size 18 :block-count 2} 1 17)))
  (is (refused? #(m/block-length shape 1 18)))
  (let [plain (vec (repeat m/max-plaintext-block 42))
        s {:block-size m/max-plaintext-block :block-count 1}
        cipher (host/seal-block (:snapshot corpus) plain s 0)]
    (is (= 262144 (count cipher)))
    (is (= plain (m/open-external host/provider (:snapshot corpus) cipher s 0)))))

(deftest random-nonces
  (let [a (host/seal-block (:snapshot corpus) (:plaintext corpus) shape 0)
        b (host/seal-block (:snapshot corpus) (:plaintext corpus) shape 0)]
    (is (not= a b))
    (is (= (:plaintext corpus) (m/open-external host/provider (:snapshot corpus) a shape 0)))))
