(ns awai.wnfs.ratchet-test
  (:require [cljs.test :refer [deftest is]]
            [awai.wnfs.ratchet :as r]
            [awai.wnfs.model :as m]
            [awai.wnfs.otehon :as h]
            [awai.wnfs.blocks :as b]
            [awai.wnfs.accumulator :as a]
            [awai.wnfs.keywrap :as kw]
            [awai.wnfs.model-test :refer [refused?]]
            ["node:fs" :as fs]))
(def corpus (js->clj (js/JSON.parse (fs/readFileSync "test/corpus/ratchets-rust.json" "utf8")) :keywordize-keys true))
(defn ascii [s] (mapv #(.charCodeAt s %) (range (count s))))
(defn initial [] (r/zero-state h/provider
                  (m/hash-bytes h/provider (into (ascii "Skip Ratchet Slt") (range 32)))
                  (m/hash-bytes h/provider (into (ascii "Skip Ratchet Lrg") (range 32)))))
(deftest upstream-ratchet-boundaries
  (doseq [{:keys [steps state temporal]} (:ratchets corpus)]
    (let [got (r/advance h/provider (initial) steps)]
      (is (= state got) (str "steps=" steps))
      (is (= temporal (r/temporal-key h/provider got))))))
(deftest hash-to-prime-corpus
  (is (= (:segment corpus) (:bytes (a/hash-prime h/provider r/revision-context (ascii "Awai WNFS corpus") 32)))))
(deftest reject-bad-state
  (is (refused? #(r/advance h/provider (initial) -1)))
  (is (refused? #(r/advance h/provider (assoc (initial) :smallCounter 256) 1)))
  (is (refused? #(a/admit-element (vec (repeat 32 0))))))
(deftest aes-kwp-roundtrip-and-refusal
  ;; RFC 5649 AES-192 KEK vector is not the WNFS AES-256 profile.
  ;; Exercise AES-256 with OpenSSL-independent Rust vector in the next corpus.
  (let [key (vec (range 32)) plain (vec (range 37)) cipher (kw/wrap-key key plain)]
    (is (= plain (kw/unwrap-key key cipher)))
    (is (refused? #(kw/unwrap-key (assoc key 0 255) cipher)))
    (doseq [i (range (count cipher))]
      (is (refused? #(kw/unwrap-key key (update cipher i bit-xor 1)))))
    (is (refused? #(kw/unwrap-key key (vec (repeat 15 0)))))))

(deftest upstream-accumulation-and-kwp
  (is (= (:commitment corpus) (a/accumulate (get-in corpus [:setup :modulus])
                                  (get-in corpus [:setup :generator]) (:segment corpus))))
  (is (= (:kwp corpus) (kw/wrap-key (vec (range 32)) (vec (range 37)))))
)
