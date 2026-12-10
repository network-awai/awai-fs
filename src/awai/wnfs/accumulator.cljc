(ns awai.wnfs.accumulator
  (:require [awai.wnfs.model :as m]
            [awai.wnfs.blocks :as b]
            [awai.wnfs.otehon :as host]
            #?(:cljs ["@noble/hashes/blake3" :as blake])
            #?(:cljs ["@noble/curves/abstract/modular" :as modular])
            #?(:cljs ["@noble/curves/abstract/utils" :as utils])
            #?(:cljs ["node:crypto" :as crypto])))

;; Arithmetic uses the established provider; no private RSA factors are generated.
#?(:cljs (defn integer-from [bytes] (utils/bytesToNumberBE (b/u8 bytes))))
#?(:cljs (defn integer-bytes [value length] (vec (utils/numberToBytesBE value length))))
#?(:clj (defn prime? [_] (m/reject :otehon-provider-required)))
#?(:cljs (defn prime? [bytes] (crypto/checkPrimeSync (b/u8 bytes) #js {:checks 64})))
(defn counter-le [n]
  (when-not (and (integer? n) (<= 0 n 4294967295)) (m/reject :invalid-prime-counter))
  (mapv #(mod (quot n %) 256) [1 256 65536 16777216]))
(defn candidate [provider domain bytes length counter]
  (when-not (and (integer? length) (<= 1 length 32)) (m/reject :prime-length))
  (let [hash (subvec (m/derive-key provider domain (into (m/octets bytes) (counter-le counter))) 0 length)]
    ;; Matches wnfs-nameaccumulator 0.3.0: counter LE, then force odd.
    (update hash (dec length) bit-or 1)))
;; The host path below returns exactly what this loop returns, faster (AWAI-4405). This is the reference.
(defn- hash-prime-reference [provider domain bytes length]
  (loop [counter 0]
    (when (> counter 65535) (m/reject :prime-search-bound))
    (let [value (candidate provider domain bytes length counter)]
      (if (prime? value) {:bytes value :counter counter} (recur (inc counter))))))
;; 3 * 5 * ... * 43: the largest such product an exact JS number can hold.
#?(:cljs (def ^:private small-primes [3 5 7 11 13 17 19 23 29 31 37 41 43]))
#?(:cljs (def ^:private small-product (js/BigInt (reduce * small-primes))))
#?(:cljs
   (defn- small-factor?
     "Whether a large odd candidate has a small prime factor, so it cannot be prime. A zero first byte is left to the
  full check, so a small prime is never mistaken for a composite."
     [value]
     (and (= 32 (.-length value)) (pos? (aget value 0))
          (let [r (js/Number (modular/mod (utils/bytesToNumberBE value) small-product))]
            (boolean (some #(zero? (rem r %)) small-primes))))))
#?(:cljs
   (defn- hash-prime-host [domain bytes length]
     (when-not (and (integer? length) (<= 1 length 32)) (m/reject :prime-length))
     (let [prefix (.update (.create blake/blake3 #js {:context domain}) (b/u8 (m/octets bytes)))
           le (js/Uint8Array. 4) view (js/DataView. (.-buffer le))]
       (loop [counter 0]
         (when (> counter 65535) (m/reject :prime-search-bound))
         (.setUint32 view 0 counter true)
         (let [value (.subarray (.digest (.update (.clone prefix) le)) 0 length)]
           (aset value (dec length) (bit-or 1 (aget value (dec length))))
           (if (and (not (small-factor? value)) (crypto/checkPrimeSync value #js {:checks 64}))
             {:bytes (vec value) :counter counter}
             (recur (inc counter))))))))
(defn hash-prime [provider domain bytes length]
  #?(:cljs (if (identical? provider host/provider)
             (hash-prime-host domain bytes length)
             (hash-prime-reference provider domain bytes length))
     :default (hash-prime-reference provider domain bytes length)))
(defn admit-element [element]
  (m/sized element 32)
  (when-not (prime? element) (m/reject :nonprime-element))
  element)
#?(:cljs
   (defn- admit-state
     "Refuses a state outside the unit group of the modulus."
     [modulus state]
     (m/sized modulus 256) (m/sized state 256)
     (let [n (integer-from modulus) u (integer-from state)]
       (when-not (and (>= (first modulus) 128) (odd? (last modulus))
                      (> u (js/BigInt 1)) (< u n))
         (m/reject :invalid-accumulator))
       (modular/invert u n))))
#?(:cljs
   (defn- power
     "state ^ element mod modulus. Raw RSA public encryption is this operation, in the platform library."
     [modulus state element]
     (let [url #(.toString (js/Buffer.from (b/u8 %)) "base64url")
           key (crypto/createPublicKey #js {:format "jwk" :key #js {:kty "RSA" :n (url modulus) :e (url element)}})]
       (m/sized (vec (crypto/publicEncrypt #js {:key key :padding (.-RSA_NO_PADDING (.-constants crypto))} (b/u8 state)))
                256))))
#?(:cljs
   (defn accumulate [modulus state element]
     (admit-element element)
     (admit-state modulus state)
     (power modulus state element)))
;; One file uses one state for all its blocks, so remember the last admitted pair (immutable vectors, by identity).
#?(:cljs (def ^:private admitted (atom nil)))
#?(:cljs
   (defn accumulate-hash
     "`accumulate` of `hash-prime`, without proving the new prime a second time."
     [modulus state domain bytes]
     (let [{:keys [bytes]} (hash-prime host/provider domain bytes 32)
           [seen-modulus seen-state] @admitted]
       (when-not (and (identical? seen-modulus modulus) (identical? seen-state state)
                      (vector? modulus) (vector? state))
         (admit-state modulus state)
         (reset! admitted [modulus state]))
       (power modulus state bytes))))
#?(:cljs (defn random-element [] (vec (js/Uint8Array. (crypto/generatePrimeSync 256 #js {:bigint false})))))
