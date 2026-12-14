(ns awai.wnfs.pack-v2
  "Additive WNFS CARv2 MultihashIndexSorted (0x0401) pack writer and
  Range-backed partial reader supporting sha2-256 (0x12), blake3-256 (0x1e),
  and mixed multi-hash packs.

  Preserves CARv1 `awai.wnfs.pack` and legacy `awai.fs.car` single-hash bytes
  untouched. Every block is verified against its CIDv1 digest (SHA-256 or
  BLAKE3-256) on both write and Range read; every header, index, and Range
  response fails closed on tampering, bad ordering, unknown multihash codes,
  or bound violations."
  (:require [awai.fs.car :as car]
            [awai.wnfs.model :as m]
            [awai.wnfs.blocks :as b]
            #?(:cljs ["multiformats/cid" :refer [CID]])
            #?(:cljs ["node:fs" :as fs])
            #?(:cljs ["node:path" :as path])
            #?(:cljs ["node:crypto" :as crypto])))

#?(:cljs
   (do
     (def default-max-pack-bytes (* 256 1024 1024))
     (def max-pack-bytes default-max-pack-bytes)
     (def max-pack-blocks 10000)
     (def default-max-index-bytes (* 1024 1024))
     (def default-max-header-bytes 4096)
     ;; Max CARv1 section frame: up to 5B varint + up to 96B CID + 262144B block
     (def max-frame-bytes (+ 5 96 262144))

     (defn- cid-key
       "Normalized index lookup key [mh-code digest-vec] for an admitted CIDv1."
       [cid]
       (let [mh (.-multihash cid)]
         [(.-code mh) (vec (.-digest mh))]))

     (defn- write-all!
       [fd buf at]
       (let [len (.-length buf)]
         (loop [written 0]
           (when (< written len)
             (let [n (fs/writeSync fd buf written (- len written) (+ at written))]
               (when-not (pos? n) (m/reject :pack-write-short))
               (recur (+ written n)))))))

     (defn- build-carv2-prefix
       [data-offset data-size index-offset]
       (b/u8 (vec (concat car/carv2-pragma
                          (repeat 16 0)
                          (car/encode-u64-le data-offset)
                          (car/encode-u64-le data-size)
                          (car/encode-u64-le index-offset)))))

     (defn encode-carv2-pack-u8
       "Build a verified CARv2 (standard IPLD 0x0401 multi-hash index) pack in
       memory as a Uint8Array. Verifies every block's CIDv1 digest (sha2-256 or
       blake3-256) before packing. Returns {:bytes u8 :blocks n :data-offset 51
       :data-size n :index-offset n :index-bytes n}."
       ([store cids trusted-root] (encode-carv2-pack-u8 store cids trusted-root {}))
       ([store cids trusted-root {:keys [max-bytes max-blocks]
                                  :or {max-bytes max-pack-bytes
                                       max-blocks max-pack-blocks}}]
        (when-not (and (pos? (count cids)) (<= (count cids) max-blocks))
          (m/reject :pack-block-bound))
        (b/admit-cid trusted-root)
        (when-not (some #(.equals trusted-root %) cids)
          (m/reject :missing-forest-root))
        (let [header-u8 (b/u8 (car/carv1-encode {:roots [(vec (.-bytes trusted-root))] :blocks []}))
              chunks (atom [header-u8])
              payload-len (atom (.-length header-u8))
              seen-cids (atom #{})
              seen-keys (atom #{})
              index-entries (atom [])]
          (doseq [cid cids]
            (b/admit-cid cid)
            (let [cid-s (.toString cid)
                  k (cid-key cid)]
              (when (contains? @seen-cids cid-s) (m/reject :duplicate-pack-cid))
              (when (contains? @seen-keys k) (m/reject :duplicate-pack-digest))
              (swap! seen-cids conj cid-s)
              (swap! seen-keys conj k)
              (let [data (b/u8 (b/verify-block cid ((or (:get-u8 store) (:get store)) cid)))
                    cid-u8 (.-bytes cid)
                    slen (+ (.-length cid-u8) (.-length data))
                    varint-u8 (b/u8 (car/encode-uvarint slen))
                    sec-len (+ (.-length varint-u8) slen)
                    off @payload-len]
                (when (> (+ 51 off sec-len) max-bytes)
                  (m/reject :pack-byte-bound))
                (swap! index-entries conj {:mh-code (first k) :digest (second k) :offset off})
                (swap! chunks conj varint-u8 cid-u8 data)
                (swap! payload-len + sec-len))))
          (let [data-offset 51
                data-size @payload-len
                index-offset (+ data-offset data-size)
                index-u8 (b/u8 (car/encode-multihash-index @index-entries))
                total-bytes (+ index-offset (.-length index-u8))]
            (when (> total-bytes max-bytes)
              (m/reject :pack-byte-bound))
            (let [prefix-u8 (build-carv2-prefix data-offset data-size index-offset)
                  all-parts (into [prefix-u8] (conj @chunks index-u8))
                  packed (js/Uint8Array.from (js/Buffer.concat (into-array all-parts)))]
              {:bytes packed
               :blocks (count cids)
               :data-offset data-offset
               :data-size data-size
               :index-offset index-offset
               :index-bytes (.-length index-u8)})))))

     (defn write-carv2-pack!
       "Atomically write a verified CARv2 (standard IPLD 0x0401 multi-hash index)
       pack to `target` for `cids` (sha2-256, blake3-256, or mixed) with root
       `trusted-root`. Rehashes and verifies every block before writing.
       Never overwrites an existing target and never publishes partial writes."
       ([store cids trusted-root target]
        (write-carv2-pack! store cids trusted-root target {}))
       ([store cids trusted-root target {:keys [max-bytes max-blocks]
                                         :or {max-bytes max-pack-bytes
                                              max-blocks max-pack-blocks}}]
        (when-not (and (pos? (count cids)) (<= (count cids) max-blocks))
          (m/reject :pack-block-bound))
        (b/admit-cid trusted-root)
        (when-not (some #(.equals trusted-root %) cids)
          (m/reject :missing-forest-root))
        (let [parent (path/dirname target)
              temp (path/join parent (str ".pack-v2-" (crypto/randomUUID)))
              fd (fs/openSync temp "wx" 384)
              data-offset 51
              pos (atom data-offset)
              payload-len (atom 0)
              seen-cids (atom #{})
              seen-keys (atom #{})
              index-entries (atom [])]
          (try
            (try
              (letfn [(append-payload! [buf]
                        (let [u (b/u8 buf)
                              len (.-length u)]
                          (when (> (+ @pos len) max-bytes)
                            (m/reject :pack-byte-bound))
                          (write-all! fd u @pos)
                          (swap! pos + len)
                          (swap! payload-len + len)))]
                ;; Reserve 51 bytes for CARv2 pragma + header (written at end).
                (write-all! fd (js/Uint8Array. data-offset) 0)
                (append-payload! (car/carv1-encode {:roots [(vec (.-bytes trusted-root))] :blocks []}))
                (doseq [cid cids]
                  (b/admit-cid cid)
                  (let [cid-s (.toString cid)
                        k (cid-key cid)]
                    (when (contains? @seen-cids cid-s) (m/reject :duplicate-pack-cid))
                    (when (contains? @seen-keys k) (m/reject :duplicate-pack-digest))
                    (swap! seen-cids conj cid-s)
                    (swap! seen-keys conj k)
                    (let [data (b/u8 (b/verify-block cid ((or (:get-u8 store) (:get store)) cid)))
                          cid-u8 (.-bytes cid)
                          off @payload-len]
                      (swap! index-entries conj {:mh-code (first k) :digest (second k) :offset off})
                      (append-payload! (car/encode-uvarint (+ (.-length cid-u8) (.-length data))))
                      (append-payload! cid-u8)
                      (append-payload! data))))
                (let [data-size @payload-len
                      index-offset (+ data-offset data-size)
                      index-u8 (b/u8 (car/encode-multihash-index @index-entries))
                      total-bytes (+ index-offset (.-length index-u8))]
                  (when (> total-bytes max-bytes)
                    (m/reject :pack-byte-bound))
                  (write-all! fd index-u8 index-offset)
                  (write-all! fd (build-carv2-prefix data-offset data-size index-offset) 0)
                  (fs/fsyncSync fd)))
              (finally (fs/closeSync fd)))
            (fs/linkSync temp target)
            (let [dir (fs/openSync parent "r")]
              (try (fs/fsyncSync dir) (finally (fs/closeSync dir))))
            (let [data-size @payload-len
                  index-offset (+ data-offset data-size)
                  stat (fs/statSync target)]
              {:bytes (.-size stat)
               :blocks (count cids)
               :data-offset data-offset
               :data-size data-size
               :index-offset index-offset
               :index-bytes (- (.-size stat) index-offset)})
            (finally (fs/unlinkSync temp))))))

     (defn file-range-reader
       "Open a local file as a synchronous Range reader {:range-get :size :close}."
       [file]
       (let [fd (fs/openSync file (bit-or (.-O_RDONLY fs/constants)
                                          (.-O_NOFOLLOW fs/constants)
                                          (.-O_NONBLOCK fs/constants)))
             closed (atom false)
             close! (fn [] (when (compare-and-set! closed false true) (fs/closeSync fd)))]
         (try
           (let [stat (fs/fstatSync fd)
                 size (.-size stat)]
             (when-not (and (.isFile stat) (<= 1 size max-pack-bytes))
               (m/reject :pack-byte-bound))
             {:size size
              :close close!
              :range-get (fn [start end]
                           (when @closed (m/reject :closed-pack))
                           (when-not (and (m/bounded-int? start) (m/bounded-int? end)
                                          (< start end) (<= end size))
                             (m/reject :pack-extent))
                           (let [length (- end start)
                                 buffer (js/Uint8Array. length)]
                             (loop [n 0]
                               (when (< n length)
                                 (let [got (fs/readSync fd buffer n (- length n) (+ start n))]
                                   (when (zero? got) (m/reject :truncated-pack))
                                   (recur (+ n got)))))
                             buffer))})
           (catch :default e (close!) (throw e)))))

     (defn- fetch-range
       "Invoke caller-supplied `(range-get start end)` with strict fail-closed
       validation on bounds, truncation, and oversized responses."
       [range-get total-size start end max-expected]
       (when-not (and (m/bounded-int? start) (m/bounded-int? end)
                      (< start end) (<= end total-size))
         (m/reject :pack-extent))
       (let [expected (- end start)]
         (when (> expected max-expected)
           (m/reject :range-bound-exceeded))
         (let [raw (range-get start end)
               buf (b/u8 raw)
               got (.-length buf)]
           (when (> got expected)
             (m/reject :oversized-range-response))
           (when (< got expected)
             (m/reject :truncated-range-response))
           buf)))

     (defn- build-frame-bounds
       "Map each payload-relative block offset in `index-entries` to its tight
       frame upper bound (next sorted offset or `data-size`)."
       [index-entries data-size]
       (let [offsets (vec (sort (distinct (vals index-entries))))
             n (count offsets)]
         (loop [i 0 out {}]
           (if (= i n)
             out
             (let [cur (nth offsets i)
                   nxt (if (< (inc i) n) (nth offsets (inc i)) data-size)]
               (recur (inc i) (assoc out cur (- nxt cur))))))))

     (defn open-carv2-pack-range
       "Open a CARv2 pack via a caller-supplied synchronous `(range-get start end)`
       function returning bytes for half-open range `[start, end)`.

       Reads ONLY:
       1. 51-byte CARv2 pragma + header (enforces characteristics == 0),
       2. Bounded CARv2 0x0401 multi-hash index (enforces max-index-bytes / max-records),
       3. Bounded CARv1 header (verifies trusted-root),
       4. On demand, each requested block frame by (payload-offset, frame-bound),
          verifying CIDv1 digest (sha2-256 or blake3-256) fail-closed before returning.

       Returns a block store {:get :get-u8 :header :index :trusted-root :close}
       compatible with `wire/open-forest`, `wire/load-forest`, `pn/resolve-node`,
       and `pn/stream-file`."
       ([range-get total-size trusted-root]
        (open-carv2-pack-range range-get total-size trusted-root {}))
       ([range-get total-size trusted-root {:keys [max-index-bytes max-records max-pack-bytes max-header-bytes close]
                                            :or {max-index-bytes default-max-index-bytes
                                                 max-records max-pack-blocks
                                                 max-pack-bytes default-max-pack-bytes
                                                 max-header-bytes default-max-header-bytes}}]
        (when-not (fn? range-get) (m/reject :invalid-range-reader))
        (when-not (and (m/bounded-int? total-size) (< 51 total-size) (<= total-size max-pack-bytes))
          (m/reject :pack-byte-bound))
        (b/admit-cid trusted-root)
        (let [closed (atom false)
              close! (fn [] (when (compare-and-set! closed false true)
                              (when (fn? close) (close))))]
          (try
            ;; 1. Read 51-byte CARv2 pragma + header.
            (let [hdr-u8 (fetch-range range-get total-size 0 51 51)
                  {:keys [data-offset data-size index-offset] :as hdr}
                  (car/parse-carv2-header (vec hdr-u8) {:total-size total-size})
                  _ (when (zero? index-offset) (m/reject :missing-carv2-index))
                  index-len (- total-size index-offset)
                  _ (when-not (<= 1 index-len max-index-bytes)
                      (m/reject :pack-index-bound))
                  ;; 2. Read bounded standard IPLD 0x0401 multi-hash index.
                  index-u8 (fetch-range range-get total-size index-offset total-size max-index-bytes)
                  decoded-index (car/decode-multihash-index
                                  (vec index-u8)
                                  {:max-index-bytes max-index-bytes
                                   :max-records max-records
                                   :data-size data-size})
                  entries (:entries decoded-index)
                  _ (when-not (contains? entries (cid-key trusted-root))
                      (m/reject :missing-forest-root))
                  ;; 3. Read bounded CARv1 header [data-offset, data-offset + first-block-offset).
                  frame-bounds (build-frame-bounds entries data-size)
                  first-block-offset (reduce min (vals entries))
                  _ (when-not (<= 1 first-block-offset max-header-bytes)
                      (m/reject :pack-header-bound))
                  carv1-hdr-u8 (fetch-range range-get total-size
                                            data-offset (+ data-offset first-block-offset)
                                            max-header-bytes)
                  carv1-hdr-vec (vec carv1-hdr-u8)
                  [hlen hstart] (car/decode-uvarint carv1-hdr-vec 0)
                  _ (when-not (and (<= 1 hlen max-header-bytes)
                                   (= (subvec carv1-hdr-vec 0 hstart) (car/encode-uvarint hlen))
                                   (= (+ hstart hlen) first-block-offset))
                      (m/reject :pack-header-bound))
                  carv1-header (b/decode (.subarray carv1-hdr-u8 hstart (+ hstart hlen)))
                  _ (when-not (and (= 1 (.-version carv1-header))
                                   (array? (.-roots carv1-header))
                                   (= 1 (.-length (.-roots carv1-header)))
                                   (.asCID CID (aget (.-roots carv1-header) 0))
                                   (.equals trusted-root (aget (.-roots carv1-header) 0)))
                      (m/reject :untrusted-pack-root))
                  ;; 4. On-demand verified Range block fetch.
                  read-block-u8
                  (fn [cid]
                    (when @closed (m/reject :closed-pack))
                    (b/admit-cid cid)
                    (let [k (cid-key cid)
                          payload-off (get entries k)
                          _ (when (nil? payload-off) (m/reject :missing-pack-block))
                          raw-bound (get frame-bounds payload-off)
                          _ (when-not (and (m/bounded-int? raw-bound) (pos? raw-bound))
                              (m/reject :pack-extent))
                          read-len (min raw-bound max-frame-bytes)
                          abs-start (+ data-offset payload-off)
                          abs-end (+ abs-start read-len)
                          frame-u8 (fetch-range range-get total-size abs-start abs-end max-frame-bytes)
                          prefix-len (min 5 (.-length frame-u8))
                          prefix-vec (vec (.subarray frame-u8 0 prefix-len))
                          [slen vlen] (car/decode-uvarint prefix-vec 0)
                          _ (when-not (and (<= 1 slen 262240)
                                           (= (subvec prefix-vec 0 vlen) (car/encode-uvarint slen))
                                           (<= (+ vlen slen) (.-length frame-u8)))
                              (m/reject :pack-varint))
                          cid-probe-end (min (+ vlen slen) (+ vlen 96))
                          parsed (.decodeFirst CID (.subarray frame-u8 vlen cid-probe-end))
                          frame-cid (b/admit-cid (aget parsed 0))
                          cid-len (.-length (.-bytes frame-cid))
                          _ (when-not (.equals cid frame-cid)
                              (m/reject :cid-mismatch))
                          body-len (- slen cid-len)
                          _ (when-not (and (<= 0 body-len 262144)
                                           (<= (+ vlen cid-len body-len) (.-length frame-u8)))
                              (m/reject :pack-extent))
                          body-u8 (.subarray frame-u8 (+ vlen cid-len) (+ vlen slen))]
                      (b/verify-block cid body-u8)))]
              {:get (fn [cid] (vec (read-block-u8 cid)))
               :get-u8 read-block-u8
               :header hdr
               :index decoded-index
               :trusted-root trusted-root
               :close close!})
            (catch :default e (close!) (throw e))))))))
