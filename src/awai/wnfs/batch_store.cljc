(ns awai.wnfs.batch-store
  "Block store that makes many blocks durable at once (AWAI-4396). Same block bytes and CIDs as `blocks/disk-store`;
  only the physical layout differs.

  Blocks are appended to a private `.pending-*` file. A commit makes that file durable, publishes it under the next
  `pack-NNNNNNNN.car` name (never replacing one), then makes the directory durable: 2 fsyncs per batch instead of
  2 per block. So a published pack is always complete, and anything else is not committed:

  - `:put` returns the CID before the block is durable. Only `:commit` makes it durable, and `private-tree/seal-tree`
    commits before it returns a root. A batch also commits by itself at `:batch-bytes`.
  - After a failed write or fsync the store refuses everything: what reached the disk is unknown.
  - A damaged or missing pack refuses to open. Leftover `.pending-*` files are counted, not deleted: they may belong
    to a live writer. Several writers can share a directory; each publishes its own packs.

  A pack is CARv1 framing with no roots. Opening reads every block's header, not its data."
  (:require [awai.fs.car :as car]
            [awai.wnfs.model :as m]
            [awai.wnfs.blocks :as b]
            #?(:cljs ["node:fs" :as fs])
            #?(:cljs ["node:path" :as path])
            #?(:cljs ["node:crypto" :as crypto])))

#?(:cljs
   (do
     (def default-batch-bytes (* 64 1024 1024))
     (def default-buffer-bytes (* 4 1024 1024)) ; written to the file at once
     (def max-batch-bytes (* 255 1024 1024))
     ;; CID (36 bytes) + the largest block.
     (def ^:private max-section 262180)
     (def ^:private header-bytes (b/u8 (car/carv1-encode {:roots [] :blocks []})))

     (defn- write-all! [fd buffer]
       (loop [at 0]
         (when (< at (.-length buffer))
           (recur (+ at (fs/writeSync fd buffer at (- (.-length buffer) at)))))))

     (def disk-io
       "The durability-relevant steps, replaceable by fault-injection tests."
       {:write write-all!
        :sync (fn [fd] (fs/fsyncSync fd))
        ;; Hard link, so an existing pack is never replaced.
        :publish (fn [temp target] (fs/linkSync temp target))
        :sync-dir (fn [root] (let [fd (fs/openSync root "r")] (try (fs/fsyncSync fd) (finally (fs/closeSync fd)))))})

     (defn- pack-name [n] (str "pack-" (.padStart (str n) 8 "0") ".car"))
     (defn- pack-number [name] (some-> (re-matches #"pack-(\d{8})\.car" name) second js/Number))

     (defn- open-read [file]
       (fs/openSync file (bit-or (.-O_RDONLY fs/constants) (.-O_NOFOLLOW fs/constants) (.-O_NONBLOCK fs/constants))))

     (defn- read-at [fd at length]
       (let [buffer (js/Buffer.alloc length)]
         (loop [n 0]
           (when (< n length)
             (let [got (fs/readSync fd buffer n (- length n) (+ at n))]
               (when (zero? got) (m/reject :truncated-pack))
               (recur (+ n got)))))
         buffer))

     (defn- section-length
       "Unsigned LEB128 at the start of `buffer`: [value width]. Minimal encodings within the bound only."
       [buffer]
       (loop [i 0 value 0]
         (when (or (>= i 3) (>= i (.-length buffer))) (m/reject :pack-varint))
         (let [byte (aget buffer i) value (+ value (* (bit-and byte 127) (js/Math.pow 128 i)))]
           (if (>= byte 128)
             (recur (inc i) value)
             (do (when (or (and (pos? i) (zero? byte)) (not (<= 36 value max-section))) (m/reject :pack-varint))
                 [value (inc i)])))))

     (defn- cid-key
       "The 36 bytes of an admitted CID, as a string: cheaper than its usual form, which nothing here shows to anyone."
       [^js cid]
       (let [bytes (.-bytes cid)] (.toString (js/Buffer.from (.-buffer bytes) (.-byteOffset bytes) (.-length bytes)) "latin1")))
     (defn- admit-cid-bytes
       "What `blocks/admit-cid` admits, checked on the 36 bytes at `at`: version 1, raw or dag-cbor, SHA-256 or BLAKE3."
       [buffer at]
       (when-not (and (= 1 (aget buffer at)) (#{85 113} (aget buffer (+ at 1)))
                      (#{18 30} (aget buffer (+ at 2))) (= 32 (aget buffer (+ at 3))))
         (m/reject :unsupported-cid)))

     (def ^:private window-bytes 65536)
     (defn- index-pack
       "CID key -> #js [file offset length] for one pack, as a JS Map. Refuses anything but whole sections up to the end
  of the file."
       [file]
       (let [fd (open-read file)]
         (try
           (let [stat (fs/fstatSync fd) size (.-size stat) start (.-length header-bytes)]
             (when-not (and (.isFile stat) (<= start size (* 256 1024 1024))) (m/reject :pack-byte-bound))
             (when-not (zero? (.compare js/Buffer (read-at fd 0 start) header-bytes)) (m/reject :pack-header))
             ;; `window` is the part of the file from `from` on. Small blocks are read past many at a time; after a
             ;; large one only the next header is.
             (loop [at start from start window (js/Buffer.alloc 0) wide? true index (js/Map.)]
               (if (= at size)
                 index
                 (let [need (min 39 (- size at))
                       inside? (<= (+ at need) (+ from (.-length window)))
                       from (if inside? from at)
                       window (if inside? window (read-at fd at (if wide? (min window-bytes (- size at)) need)))
                       prefix (.subarray window (- at from) (+ (- at from) need))
                       [length width] (section-length prefix)]
                   (when (> (+ at width length) size) (m/reject :truncated-pack))
                   (when (< (.-length prefix) (+ width 36)) (m/reject :truncated-pack))
                   (admit-cid-bytes prefix width)
                   (.set index (.toString prefix "latin1" width (+ width 36)) #js [file (+ at width 36) (- length 36)])
                   (recur (+ at width length) from window (< length 16384) index)))))
           (finally (fs/closeSync fd)))))

     (defn- uvarint!
       "Writes `n` to `buffer` as unsigned LEB128. Returns how many bytes that took."
       [buffer n]
       (loop [i 0 n n]
         (if (< n 128)
           (do (aset buffer i n) (inc i))
           (do (aset buffer i (bit-or 128 (bit-and n 127))) (recur (inc i) (unsigned-bit-shift-right n 7))))))
     (defn batch-store
       "Options: :cid-hash (as `blocks/disk-store`), :batch-bytes (default 64 MiB), :buffer-bytes (default 4 MiB), :io (tests)."
       ([root] (batch-store root {}))
       ([root {:keys [cid-hash batch-bytes buffer-bytes io]
               :or {cid-hash :sha256 batch-bytes default-batch-bytes buffer-bytes default-buffer-bytes io disk-io}}]
        (when-not (and (integer? batch-bytes) (<= 1 batch-bytes max-batch-bytes)) (m/reject :invalid-batch-bytes))
        (when-not (fs/existsSync root) (fs/mkdirSync root #js {:mode 448}))
        (when-not (.isDirectory (fs/lstatSync root)) (m/reject :invalid-store-root))
        (let [root (fs/realpathSync root)
              index (js/Map.)       ; committed blocks
              last-pack (atom 0)    ; highest pack number indexed
              batch (atom nil)      ; {:fd :temp :size :index}, the index a JS Map of CID key -> #js [offset length]
              status (atom :open)
              buffer (js/Buffer.allocUnsafe buffer-bytes)
              raw-cid (js/Buffer.alloc 36) ; the CID of a raw block, once its hash is in place
              _ (.set raw-cid #js [1 85 18 32])
              varint (js/Buffer.alloc 8)
              buffered (atom 0)     ; bytes of the batch that are in `buffer`, not yet in its file
              refresh! (fn []
                         (let [numbers (sort (keep pack-number (fs/readdirSync root)))]
                           (when-not (= numbers (range 1 (inc (count numbers)))) (m/reject :missing-pack))
                           (when (< (count numbers) @last-pack) (m/reject :missing-pack))
                           ;; A pack may be visible before its name is durable (a writer between publish and sync-dir,
                           ;; or stopped there). Make it durable before any block in it counts as stored.
                           (when (> (count numbers) @last-pack) ((:sync-dir io) root))
                           (doseq [n (drop @last-pack numbers)]
                             (.forEach (index-pack (path/join root (pack-name n))) (fn [at k] (.set index k at)))
                             (reset! last-pack n))))
              admit! (fn [] (case @status :open nil :failed (m/reject :store-failed) (m/reject :closed-store)))
              ;; Any failure while writing leaves unknown bytes behind, so nothing later may claim to be durable.
              guarded (fn [f] (try (f) (catch :default e (reset! status :failed) (throw e))))
              flush! (fn []
                       (when (pos? @buffered)
                         (guarded (fn [] ((:write io) (:fd @batch) (.subarray buffer 0 @buffered))))
                         (reset! buffered 0)))
              append! (fn [parts]
                        (let [length (reduce + (map #(.-length %) parts))]
                          (when (> (+ @buffered length) buffer-bytes) (flush!))
                          (if (> length buffer-bytes)
                            (guarded (fn [] ((:write io) (:fd @batch) (js/Buffer.concat (into-array parts)))))
                            (doseq [part parts]
                              (.set buffer part @buffered)
                              (swap! buffered + (.-length part))))
                          length))
              drop-batch! (fn [{:keys [fd temp]}]
                            (reset! buffered 0)
                            (fs/closeSync fd) (fs/unlinkSync temp) (reset! batch nil))
              read-raw (fn [cid]
                         (admit!)
                         (b/admit-cid cid)
                         (let [k (cid-key cid)
                               pending (some-> @batch :index (.get k))]
                           (if pending
                             (do (flush!) (read-at (:fd @batch) (aget pending 0) (aget pending 1)))
                             (let [[file at length] (or (.get index k)
                                                        (do (refresh!) (.get index k)) ; another writer's pack
                                                        (m/reject :missing-block))
                                   fd (open-read file)]
                               (try (read-at fd at length) (finally (fs/closeSync fd)))))))
              read-u8 (fn [cid] (b/verify-block cid (read-raw cid)))
              publish! (fn [temp]
                         (loop [n (inc @last-pack)]
                           (let [target (path/join root (pack-name n))
                                 taken? (try ((:publish io) temp target) false
                                             (catch :default e (if (= "EEXIST" (.-code e)) true (throw e))))]
                             (if taken? (recur (inc n)) n))))
              commit! (fn []
                        (admit!)
                        (when-let [{:keys [fd temp] :as current} @batch]
                          (guarded
                           (fn []
                             (flush!)
                             ((:sync io) fd)
                             (let [before @last-pack n (publish! temp)]
                               (if (= n (inc before))
                                 ;; No other writer got in between, so this batch's own index is the new pack's.
                                 (let [file (path/join root (pack-name n))]
                                   ((:sync-dir io) root)
                                   (.forEach (:index current) (fn [at k] (.set index k #js [file (aget at 0) (aget at 1)])))
                                   (reset! last-pack n))
                                 (refresh!)))
                             (drop-batch! current))))
                        nil)
              start-batch! (fn []
                             (let [temp (path/join root (str ".pending-" (crypto/randomUUID)))
                                   fd (fs/openSync temp "wx+" 384)]
                               (reset! batch {:fd fd :temp temp :size (.-length header-bytes) :index (js/Map.)})
                               (append! [header-bytes])))
              store-block! (fn [cid bytes]
                             (let [k (cid-key cid)]
                               (if (or (some-> @batch :index (.has k)) (.has index k))
                                 ;; As in disk-store, existing bytes must still verify.
                                 (read-u8 cid)
                                 (do
                                   (guarded
                                    (fn []
                                      (when-not @batch (start-batch!))
                                      (let [length (append! [(b/u8 (car/encode-uvarint (+ 36 (.-length bytes)))) (.-bytes cid) bytes])
                                            end (+ (:size @batch) length)]
                                        (swap! batch assoc :size end)
                                        (.set (:index @batch) k #js [(- end (.-length bytes)) (.-length bytes)]))))
                                   (when (>= (:size @batch) batch-bytes) (commit!))))
                               cid))]
          (refresh!)
          {:get (fn [cid] (vec (read-u8 cid)))
           :get-u8 read-u8
           ;; Not checked against the CID: only for a caller that checks it, as `awai.graph.pool` does on its threads.
           :get-unverified read-raw
           :put (fn [codec bytes]
                  (admit!)
                  (let [bytes (b/u8 bytes)] (store-block! (b/cid-of codec bytes cid-hash) bytes)))
           ;; The CID is taken on trust: only for a caller that computed it from these bytes, as `awai.graph.pool` does
           ;; on its threads. Reading the block still checks it.
           :put-hashed (fn [cid bytes] (admit!) (store-block! (b/admit-cid cid) bytes))
           ;; As `:put-hashed`, for a raw block and its SHA-256 hash; (cid) makes its CID, and is only called if the block
           ;; is here already. Making a CID and several small lists per block was much of the cost of many small files.
           :put-raw-hashed (fn [^js hash ^js bytes cid]
                             (admit!)
                             (.set raw-cid hash 4)
                             (let [k (.toString raw-cid "latin1") length (.-length bytes)]
                               (if (or (some-> @batch :index (.has k)) (.has index k))
                                 (read-u8 (cid))
                                 (do
                                   (guarded
                                    (fn []
                                      (when-not @batch (start-batch!))
                                      (let [prefix (uvarint! varint (+ 36 length)) section (+ prefix 36 length)]
                                        (if (> section buffer-bytes)
                                          (append! [(.subarray varint 0 prefix) raw-cid bytes])
                                          (do (when (> (+ @buffered section) buffer-bytes) (flush!))
                                              (let [at @buffered]
                                                (.copy varint buffer at 0 prefix)
                                                (.copy raw-cid buffer (+ at prefix))
                                                (.set buffer bytes (+ at prefix 36))
                                                (reset! buffered (+ at section)))))
                                        (let [current @batch end (+ (:size current) section)]
                                          (swap! batch assoc :size end)
                                          (.set (:index current) k #js [(- end length) length])))))
                                   (when (>= (:size @batch) batch-bytes) (commit!)))))
                             nil)
           :commit commit!
           ;; {:committed blocks, :uncommitted blocks in this writer, :pending-files left by any writer}
           :status (fn [] {:status @status :committed (.-size index)
                           :uncommitted (if-let [current @batch] (.-size (:index current)) 0)
                           :pending-files (count (filter #(re-find #"^\.pending-" %) (fs/readdirSync root)))})
           ;; Closing does not commit: uncommitted blocks were never reported as saved.
           :close (fn []
                    (when-let [current @batch] (drop-batch! current))
                    (when (= :open @status) (reset! status :closed))
                    nil)})))))
