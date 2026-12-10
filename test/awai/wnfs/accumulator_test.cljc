(ns awai.wnfs.accumulator-test
  "AWAI-4405: the host path must give exactly the reference results."
  (:require [cljs.test :refer [deftest is testing]]
            [awai.wnfs.accumulator :as a]
            [awai.wnfs.model :as m]
            [awai.wnfs.otehon :as host]
            [awai.wnfs.model-test :refer [refused?]]
            ["@noble/curves/abstract/modular" :as modular]
            ["node:crypto" :as crypto]
            ["node:fs" :as fs]))

(def setup (:setup (js->clj (js/JSON.parse (fs/readFileSync "test/corpus/ratchets-rust.json" "utf8")) :keywordize-keys true)))
(def modulus (:modulus setup))
;; Not identical to host/provider, so `hash-prime` takes the reference path.
(def reference (reify m/Primitives (derive-key [_ context material] (m/derive-key host/provider context material))))
(defn random [n] (vec (crypto/randomBytes n)))
(defn noble-power [state element]
  (a/integer-bytes (modular/pow (a/integer-from state) (a/integer-from element) (a/integer-from modulus)) 256))

(deftest hash-prime-equals-reference
  (doseq [length [32 32 32 32 32 32 32 32 31 16 8 2 1 1 1 1]
          size [0 32 40]]
    (let [bytes (random size)]
      (is (= (a/hash-prime reference "awai test" bytes length) (a/hash-prime host/provider "awai test" bytes length)))))
  (doseq [length [0 33 1.5 nil]]
    (is (refused? #(a/hash-prime host/provider "awai test" [1] length))))
  (is (refused? #(a/hash-prime host/provider "awai test" [256] 32))))

(deftest accumulate-equals-reference
  (doseq [_ (range 12)]
    (let [state (a/accumulate modulus (:generator setup) (a/random-element))
          element (a/random-element) bytes (random 40)
          prime (:bytes (a/hash-prime reference "awai test" bytes 32))]
      (is (= (noble-power state element) (a/accumulate modulus state element)))
      (is (= (noble-power state prime) (a/accumulate modulus state prime) (a/accumulate-hash modulus state "awai test" bytes)))))
  (testing "small states keep their leading zeros"
    (let [state (conj (vec (repeat 255 0)) 2) element (a/random-element)]
      (is (= (noble-power state element) (a/accumulate modulus state element))))))

(deftest invalid-inputs-stay-refused
  (let [good (:generator setup) element (a/random-element)
        states {"zero" (vec (repeat 256 0)) "one" (conj (vec (repeat 255 0)) 1) "modulus" modulus
                "above modulus" (vec (repeat 256 255)) "short" (subvec good 1) "not bytes" (assoc good 0 256)}]
    (doseq [[what state] states]
      (testing what
        ;; A good call first: the remembered state must not let a different one through.
        (is (= 256 (count (a/accumulate-hash modulus good "awai test" [1]))))
        (is (refused? #(a/accumulate modulus state element)))
        (is (refused? #(a/accumulate-hash modulus state "awai test" [1])))
        (is (refused? #(a/accumulate-hash modulus state "awai test" [1])) "and not remembered either")))
    (testing "a state sharing a factor with the modulus"
      (let [;; 3 * odd number, 2048 bits: 3 is not a unit.
            composite (loop [bytes (assoc (random 256) 0 200)]
                        (let [bytes (update bytes 255 bit-or 1)]
                          (if (= (js/BigInt 0) (modular/mod (a/integer-from bytes) (js/BigInt 3))) bytes (recur (assoc (random 256) 0 200)))))
            three (conj (vec (repeat 255 0)) 3)]
        (is (refused? #(a/accumulate composite three element)))
        (is (refused? #(a/accumulate-hash composite three "awai test" [1])))))
    (doseq [bad [(assoc modulus 255 (bit-and 254 (peek modulus))) (assoc modulus 0 1) (subvec modulus 1)]]
      (is (refused? #(a/accumulate bad good element)))
      (is (refused? #(a/accumulate-hash bad good "awai test" [1]))))
    (is (refused? #(a/accumulate modulus good (assoc element 31 4))) "a composite element")))
