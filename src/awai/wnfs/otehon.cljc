(ns awai.wnfs.otehon
  (:require [awai.wnfs.model :as model]
            #?(:cljs ["@noble/hashes/blake3" :as blake])
            #?(:cljs ["@noble/ciphers/chacha" :as chacha])
            #?(:cljs ["node:crypto" :as crypto])))

#?(:cljs
   (def provider
     (reify model/Primitives
       (hash-bytes [_ material]
         (vec (blake/blake3 (js/Uint8Array.from (clj->js material)))))
       (derive-key [_ context material]
         (vec (blake/blake3 (js/Uint8Array.from (clj->js material))
                           #js {:context context})))
       (seal-xchacha [_ key nonce plaintext]
         (vec (.encrypt (chacha/xchacha20poly1305
                          (js/Uint8Array.from (clj->js key))
                          (js/Uint8Array.from (clj->js nonce)))
                        (js/Uint8Array.from (clj->js plaintext)))))
       (open-xchacha [_ key nonce ciphertext]
         (try
           (vec (.decrypt (chacha/xchacha20poly1305
                            (js/Uint8Array.from (clj->js key))
                            (js/Uint8Array.from (clj->js nonce)))
                          (js/Uint8Array.from (clj->js ciphertext))))
           (catch :default _ (model/reject :authentication-failed)))))))

#?(:cljs (defn random-key [] (vec (crypto/randomBytes 32))))
#?(:cljs
   (defn seal-block [key plaintext shape index]
     (model/seal-external provider key (vec (crypto/randomBytes 24)) plaintext shape index)))

#?(:cljs
   (defn hash-label [label]
     (model/sized label 256)
     (vec (blake/blake3 (js/Uint8Array.from (clj->js label))))))
