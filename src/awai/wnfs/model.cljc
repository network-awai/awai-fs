(ns awai.wnfs.model)

(def spec-revision "5229f36dc023904bb5c71eea3cc56b4fd5fbbe13")
(def max-plaintext-block (- 262144 40))
(def snapshot-context "wnfs/1.0/snapshot key derivation from temporal")

(defn reject [code]
  (throw (ex-info (name code) {:code code})))

(defn octets [value]
  (when-not (and (vector? value)
                 (every? #(and (integer? %) (<= 0 % 255)) value))
    (reject :invalid-bytes))
  value)

(defn sized [value size]
  (octets value)
  (when-not (= size (count value)) (reject :invalid-length))
  value)

(defn bounded-int? [n]
  (and (integer? n) (<= 0 n 9007199254740991)))

(defn external-shape [{:keys [block-size block-count]}]
  (when-not (and (bounded-int? block-size) (<= 1 block-size max-plaintext-block)
                 (bounded-int? block-count) (pos? block-count))
    (reject :invalid-external-shape)))

(defn block-length [shape index length]
  (external-shape shape)
  (when-not (and (bounded-int? index) (< index (:block-count shape))
                 (bounded-int? length) (<= 1 length (:block-size shape))
                 (or (= index (dec (:block-count shape)))
                     (= length (:block-size shape))))
    (reject :invalid-block-length)))

(defprotocol Primitives
  (hash-bytes [provider material])
  (derive-key [provider context material])
  (seal-xchacha [provider key nonce plaintext])
  (open-xchacha [provider key nonce ciphertext]))

(defn snapshot-key [provider temporal-key]
  (sized (derive-key provider snapshot-context (sized temporal-key 32)) 32))

;; Low-level deterministic corpus entry. Production callers must generate a
;; fresh random key per content change and a fresh random nonce per block.
(defn seal-external [provider key nonce plaintext shape index]
  (sized key 32)
  (sized nonce 24)
  (octets plaintext)
  (block-length shape index (count plaintext))
  (let [ciphertext (seal-xchacha provider key nonce plaintext)]
    (sized ciphertext (+ 16 (count plaintext)))
    (into nonce ciphertext)))

(defn open-external [provider key sealed shape index]
  (sized key 32)
  (octets sealed)
  (block-length shape index (- (count sealed) 40))
  (let [plaintext (open-xchacha provider key (subvec sealed 0 24) (subvec sealed 24))]
    (sized plaintext (- (count sealed) 40))))
