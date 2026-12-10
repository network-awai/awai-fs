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
            #?(:cljs ["multiformats/cid" :refer [CID]])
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

     (defn- index-pack
       "CID string -> [file offset length] for one pack. Refuses anything but whole sections up to the end of the file."
       [file]
       (let [fd (open-read file)]
         (try
           (let [stat (fs/fstatSync fd) size (.-size stat) start (.-length header-bytes)]
             (when-not (and (.isFile stat) (<= start size (* 256 1024 1024))) (m/reject :pack-byte-bound))
             (when-not (zero? (.compare js/Buffer (read-at fd 0 start) header-bytes)) (m/reject :pack-header))
             (loop [at start index (transient {})]
               (if (= at size)
                 (persistent! index)
                 (let [prefix (read-at fd at (min 39 (- size at)))
                       [length width] (section-length prefix)
                       _ (when (> (+ at width length) size) (m/reject :truncated-pack))
                       cid (b/admit-cid (.decode CID (.subarray prefix width (+ width 36))))]
                   (recur (+ at width length)
                          (assoc! index (.toString cid) [file (+ at width 36) (- length 36)]))))))
           (finally (fs/closeSync fd)))))

     (defn batch-store
       "Options: :cid-hash (as `blocks/disk-store`), :batch-bytes (default 64 MiB), :buffer-bytes (default 4 MiB), :io (tests)."
       ([root] (batch-store root {}))
       ([root {:keys [cid-hash batch-bytes buffer-bytes io]
               :or {cid-hash :sha256 batch-bytes default-batch-bytes buffer-bytes default-buffer-bytes io disk-io}}]
        (when-not (and (integer? batch-bytes) (<= 1 batch-bytes max-batch-bytes)) (m/reject :invalid-batch-bytes))
        (when-not (fs/existsSync root) (fs/mkdirSync root #js {:mode 448}))
        (when-not (.isDirectory (fs/lstatSync root)) (m/reject :invalid-store-root))
        (let [root (fs/realpathSync root)
              index (atom {})       ; committed blocks
              last-pack (atom 0)    ; highest pack number indexed
              batch (atom nil)      ; {:fd :temp :size :index}
              status (atom :open)
              buffer (js/Buffer.allocUnsafe buffer-bytes)
              buffered (atom 0)     ; bytes of the batch that are in `buffer`, not yet in its file
              refresh! (fn []
                         (let [numbers (sort (keep pack-number (fs/readdirSync root)))]
                           (when-not (= numbers (range 1 (inc (count numbers)))) (m/reject :missing-pack))
                           (when (< (count numbers) @last-pack) (m/reject :missing-pack))
                           ;; A pack may be visible before its name is durable (a writer between publish and sync-dir,
                           ;; or stopped there). Make it durable before any block in it counts as stored.
                           (when (> (count numbers) @last-pack) ((:sync-dir io) root))
                           (doseq [n (drop @last-pack numbers)]
                             (swap! index merge (index-pack (path/join root (pack-name n))))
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
                         (let [k (.toString cid)
                               pending (get-in @batch [:index k])]
                           (if pending
                             (do (flush!) (read-at (:fd @batch) (first pending) (second pending)))
                             (let [[file at length] (or (get @index k)
                                                        (do (refresh!) (get @index k)) ; another writer's pack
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
                                   (swap! index into (map (fn [[k [at length]]] [k [file at length]])) (:index current))
                                   (reset! last-pack n))
                                 (refresh!)))
                             (drop-batch! current))))
                        nil)
              start-batch! (fn []
                             (let [temp (path/join root (str ".pending-" (crypto/randomUUID)))
                                   fd (fs/openSync temp "wx+" 384)]
                               (reset! batch {:fd fd :temp temp :size (.-length header-bytes) :index {}})
                               (append! [header-bytes])))
              store-block! (fn [cid bytes]
                             (let [k (.toString cid)]
                               (if (or (get-in @batch [:index k]) (get @index k))
                                 ;; As in disk-store, existing bytes must still verify.
                                 (read-u8 cid)
                                 (do
                                   (guarded
                                    (fn []
                                      (when-not @batch (start-batch!))
                                      (let [length (append! [(b/u8 (car/encode-uvarint (+ 36 (.-length bytes)))) (.-bytes cid) bytes])
                                            end (+ (:size @batch) length)]
                                        (swap! batch #(-> % (assoc :size end)
                                                          (assoc-in [:index k] [(- end (.-length bytes)) (.-length bytes)]))))))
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
           :commit commit!
           ;; {:committed blocks, :uncommitted blocks in this writer, :pending-files left by any writer}
           :status (fn [] {:status @status :committed (count @index) :uncommitted (count (:index @batch))
                           :pending-files (count (filter #(re-find #"^\.pending-" %) (fs/readdirSync root)))})
           ;; Closing does not commit: uncommitted blocks were never reported as saved.
           :close (fn []
                    (when-let [current @batch] (drop-batch! current))
                    (when (= :open @status) (reset! status :closed))
                    nil)})))))
