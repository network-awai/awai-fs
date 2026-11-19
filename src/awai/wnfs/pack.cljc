(ns awai.wnfs.pack
  (:require [awai.fs.car :as car]
            [awai.wnfs.model :as m]
            [awai.wnfs.blocks :as b]
            #?(:cljs ["multiformats/cid" :refer [CID]])
            #?(:cljs ["node:fs" :as fs])
            #?(:cljs ["node:path" :as path])
            #?(:cljs ["node:crypto" :as crypto])))

;; Portable CARv1 framing from the existing owning codec. CID identity is kept
;; byte-for-byte; physical offsets never enter WNFS keys, names or CIDs.
#?(:cljs
   (do
     (def max-pack-bytes (* 256 1024 1024))
     (defn write-pack! [store cids trusted-root target]
       (when (> (count cids) 10000) (m/reject :pack-block-bound))
       (b/admit-cid trusted-root)
       (when-not (some #(.equals trusted-root %) cids) (m/reject :missing-forest-root))
       (let [parent (path/dirname target) temp (path/join parent (str ".pack-" (crypto/randomUUID)))
             fd (fs/openSync temp "wx" 384) total (atom 0) seen (atom #{})]
         (try
           (try
             (letfn [(write [bytes]
                       (when (> (swap! total + (m/blen bytes)) max-pack-bytes) (m/reject :pack-byte-bound))
                       (fs/writeFileSync fd (b/u8 bytes)))]
               (write (car/carv1-encode {:roots [(vec (.-bytes trusted-root))] :blocks []}))
               (doseq [cid cids]
                 (when (contains? @seen (.toString cid)) (m/reject :duplicate-pack-cid))
                 (swap! seen conj (.toString cid))
                 (let [data (b/verify-block cid ((or (:get-u8 store) (:get store)) cid))
                       cid-bytes (vec (.-bytes cid))]
                   (write (car/encode-uvarint (+ (count cid-bytes) (m/blen data))))
                   (write cid-bytes) (write data)))
               (fs/fsyncSync fd))
             (finally (fs/closeSync fd)))
           (fs/linkSync temp target)
           (let [dir (fs/openSync parent "r")]
             (try (fs/fsyncSync dir) (finally (fs/closeSync dir))))
           {:bytes @total :blocks (count cids)}
           (finally (fs/unlinkSync temp)))))
     (defn open-pack [file trusted-root]
       (b/admit-cid trusted-root)
       (let [fd (fs/openSync file (bit-or (.-O_RDONLY fs/constants) (.-O_NOFOLLOW fs/constants) (.-O_NONBLOCK fs/constants)))
             closed (atom false)
             close! (fn [] (when (compare-and-set! closed false true) (fs/closeSync fd)))]
         (try
           (let [stat (fs/fstatSync fd) size (.-size stat)]
             (when-not (and (.isFile stat) (<= 1 size max-pack-bytes)) (m/reject :pack-byte-bound))
             (letfn [(read-u8 [at length]
                       (when-not (and (m/bounded-int? at) (m/bounded-int? length) (<= (+ at length) size)
                                      (<= length 262240)) (m/reject :pack-extent))
                       (let [buffer (js/Buffer.alloc length)]
                         (loop [n 0]
                           (when (< n length)
                             (let [got (fs/readSync fd buffer n (- length n) (+ at n))]
                               (when (zero? got) (m/reject :truncated-pack))
                               (recur (+ n got)))))
                         buffer))
                     (read-at [at length] (vec (read-u8 at length)))
                     (varint-at [at]
                       (let [prefix (read-at at (min 5 (- size at)))
                             [value next] (car/decode-uvarint prefix 0)]
                         (when-not (and (<= 1 value 262240) (= (subvec prefix 0 next) (car/encode-uvarint value)))
                           (m/reject :pack-varint))
                         [value (+ at next)]))]
               (let [[length at] (varint-at 0)
                     _ (when (> length 4096) (m/reject :pack-header-bound))
                     header (b/decode (read-at at length))]
                 (when-not (and (= 1 (.-version header)) (array? (.-roots header))
                                (= 1 (.-length (.-roots header)))
                                (.asCID CID (aget (.-roots header) 0))
                                (.equals trusted-root (aget (.-roots header) 0)))
                   (m/reject :untrusted-pack-root))
                 (let [index
                       (loop [at (+ at length) index {}]
                         (if (= at size) index
                             (let [[length start] (varint-at at)
                                   prefix (read-at start (min 96 length))
                                   parsed (.decodeFirst CID (b/u8 prefix))
                                   cid (b/admit-cid (aget parsed 0))
                                   cid-length (.-length (.-bytes cid))
                                   name (.toString cid)]
                               (when (or (>= (count index) 10000) (contains? index name)
                                          (> (+ start length) size) (> (- length cid-length) 262144))
                                 (m/reject :pack-index-bound))
                               (recur (+ start length) (assoc index name [(+ start cid-length) (- length cid-length)])))))]
                   (when-not (contains? index (.toString trusted-root)) (m/reject :missing-forest-root))
                   {:get (fn [cid]
                           (when @closed (m/reject :closed-pack))
                           (b/admit-cid cid)
                           (let [[at length] (or (get index (.toString cid)) (m/reject :missing-pack-block))]
                             (b/verify-block cid (read-at at length))))
                    :get-u8 (fn [cid]
                              (when @closed (m/reject :closed-pack))
                              (b/admit-cid cid)
                              (let [[at length] (or (get index (.toString cid)) (m/reject :missing-pack-block))]
                                (b/verify-block cid (read-u8 at length))))
                    :cids (mapv #(.parse CID %) (keys index))
                    :close close!}))))
           (catch :default e (close!) (throw e)))))))
