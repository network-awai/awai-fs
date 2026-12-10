(ns awai.graph.object
  "awai-graph-v1 encrypted objects. See docs/awai-graph-v1.md."
  (:require [awai.wnfs.model :as m]
            [awai.wnfs.blocks :as b]
            #?(:cljs ["multiformats/cid" :refer [CID]])
            #?(:cljs ["multiformats/hashes/digest" :as digest])
            #?(:cljs ["node:crypto" :as crypto])
            #?(:cljs ["node:zlib" :as zlib])))

#?(:cljs
   (do
     (def prefix "awai-graph-v1/")
     (def ref-size 64)
     (def max-payload (- 262144 16))
     (def ^:private zero-nonce (js/Buffer.alloc 12))

     (defn hmac [key data] (.digest (.update (crypto/createHmac "sha256" key) data)))

     (defn context
       "Per-kind keys for one root secret, over one block store."
       [store secret]
       (let [secret (b/u8 (m/sized secret 32))
             kind (fn [k] {:key (hmac secret (str prefix k)) :aad (js/Buffer.from (str prefix k))})]
         {:store store :kinds (into {} (for [k ["chunk" "list" "node" "commit" "tags" "head"]] [k (kind k)]))
          :nodes (atom {})}))

     (defn- encrypt [key nonce aad payload]
       (let [c (doto (crypto/createCipheriv "aes-256-gcm" key nonce) (.setAAD aad))]
         (js/Buffer.concat #js [(.update c payload) (.final c) (.getAuthTag c)])))
     (defn- decrypt [key nonce aad object]
       (let [end (- (.-length object) 16)]
         (when (neg? end) (m/reject :ciphertext-bound))
         (try
           (let [d (doto (crypto/createDecipheriv "aes-256-gcm" key nonce #js {:authTagLength 16})
                     (.setAAD aad) (.setAuthTag (.subarray object end)))]
             (js/Buffer.concat #js [(.update d (.subarray object 0 end)) (.final d)]))
           (catch :default _ (m/reject :authentication-failed)))))

     (defn admit-ref [ref]
       (when-not (and (m/u8? ref) (= ref-size (.-length ref))) (m/reject :invalid-ref))
       ref)
     (defn ref-cid [ref] (.createV1 CID 85 (digest/create 18 (.slice (js/Uint8Array.from (admit-ref ref)) 0 32))))

     (defn seal-object [{:keys [key aad]} payload]
       (when-not (<= 1 (.-length payload) max-payload) (m/reject :object-bound))
       (let [key (hmac key payload)]
         {:key key :object (encrypt key zero-nonce aad payload)}))
     (defn open-object [{:keys [aad]} key object] (decrypt key zero-nonce aad object))

     (defn put!
       "Stores a payload; returns its ref."
       [{:keys [store kinds]} kind payload]
       (let [{:keys [key object]} (seal-object (get kinds kind) payload)
             cid ((:put store) 85 object)]
         (js/Buffer.concat #js [(.-digest (.-multihash cid)) key])))
     (defn fetch [{:keys [store kinds]} kind ref]
       (open-object (get kinds kind) (.subarray ref 32) ((:get-u8 store) (ref-cid ref))))

     (defn seal-head [{:keys [kinds]} name payload]
       (let [nonce (crypto/randomBytes 12) {:keys [key aad]} (get kinds "head")]
         (js/Buffer.concat #js [nonce (encrypt key nonce (js/Buffer.concat #js [aad (js/Buffer.from (str "/" name))]) payload)])))
     (defn open-head [{:keys [kinds]} name bytes]
       (when-not (<= 28 (.-length bytes) 4096) (m/reject :invalid-head))
       (let [{:keys [key aad]} (get kinds "head")]
         (decrypt key (.subarray bytes 0 12) (js/Buffer.concat #js [aad (js/Buffer.from (str "/" name))]) (.subarray bytes 12))))

     (def ^:private raw-tag (js/Buffer.from #js [0]))
     (def ^:private zstd-tag (js/Buffer.from #js [1]))
     (defn admit-chunk [data]
       (when-not (<= 1 (.-length data) m/max-plaintext-block) (m/reject :chunk-bound))
       data)
     (defn chunk-payload [data]
       (let [small (zlib/zstdCompressSync (admit-chunk data))]
         (js/Buffer.concat (if (<= (.-length small) (* 0.9375 (.-length data))) #js [zstd-tag small] #js [raw-tag data]))))
     (defn chunk-data [payload]
       (let [body (.subarray payload 1)]
         (admit-chunk
          (case (aget payload 0)
            0 body
            1 (try (zlib/zstdDecompressSync body #js {:maxOutputLength m/max-plaintext-block})
                   (catch :default _ (m/reject :invalid-compression)))
            (m/reject :unknown-chunk)))))
     (defn put-chunk! [ctx data] (put! ctx "chunk" (chunk-payload data)))
     (defn fetch-chunk [ctx ref] (chunk-data (fetch ctx "chunk" ref)))

     (defn encode [value] (b/encode-u8 value))
     (defn decode [bytes]
       (try (b/decode bytes) (catch :default e (if (ex-data e) (throw e) (m/reject :invalid-cbor)))))))
