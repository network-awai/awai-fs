(ns awai.wnfs.pack-v2-test
  "AWAI-4435: CARv2 MultihashIndexSorted (0x0401) multi-hash (SHA-256 + BLAKE3)
  and WNFS Range-backed partial pack reader tests."
  (:require [cljs.test :refer [deftest is testing]]
            [awai.fs.car :as car]
            [awai.wnfs.model :as m]
            [awai.wnfs.blocks :as b]
            [awai.wnfs.wire :as wire]
            [awai.wnfs.private-tree :as tree]
            [awai.wnfs.private-node :as pn]
            [awai.wnfs.pack-v2 :as pack2]
            ["@noble/hashes/blake3" :as blake]
            ["multiformats/cid" :refer [CID]]
            ["node:fs" :as fs]
            ["node:path" :as path]
            ["node:crypto" :as crypto]))

(defn- setup []
  (:setup (js->clj (js/JSON.parse (fs/readFileSync "test/corpus/ratchets-rust.json" "utf8")) :keywordize-keys true)))

(defn- sha256-hex [u8]
  (.digest (.update (crypto/createHash "sha256") (b/u8 u8)) "hex"))

(defn- deterministic-bytes [seed length]
  (let [out (js/Uint8Array. length)]
    (loop [i 0 state (bit-and seed 0xffffffff)]
      (when (< i length)
        (let [next-state (bit-and (+ (* state 1103515245) 12345) 0x7fffffff)]
          (aset out i (bit-and (unsigned-bit-shift-right next-state 16) 0xff))
          (recur (inc i) next-state))))
    out))

(defn- err-data [f]
  (try
    (f)
    ::no-throw
    (catch :default e
      (or (ex-data e) {:message (.-message e)}))))

(defn- read-file-sha [store forest access file-path]
  (let [h (crypto/createHash "sha256")]
    (pn/stream-file store forest (pn/resolve-node store forest access file-path)
                    (fn [part] (.update h (b/u8 part))))
    (.digest h "hex")))

(defn- instrumented-u8-range [pack-u8]
  (let [stats (atom {:reads 0 :bytes 0 :ranges []})]
    {:stats stats
     :size (.-length pack-u8)
     :range-get (fn [start end]
                  (swap! stats (fn [s]
                                 (-> s
                                     (update :reads inc)
                                     (update :bytes + (- end start))
                                     (update :ranges conj [start end]))))
                  (.subarray pack-u8 start end))}))

(defn- with-tmp-dir [f]
  (let [base (path/resolve "../../.agent-output/wnfs-pack-v2-tests")
        _ (fs/mkdirSync base #js {:recursive true})
        dir (fs/mkdtempSync (path/join base "case-"))]
    (try
      (f dir)
      (finally
        (fs/rmSync dir #js {:recursive true :force true})))))

(defn- mixed-mem-store
  "In-memory block store that writes DAG-CBOR (0x71) blocks with :sha256 and
  raw (0x55) blocks alternating :blake3 and :sha256, producing a genuinely mixed
  SHA-256 + BLAKE3 WNFS tree."
  []
  (let [blocks (atom {})
        raw-counter (atom 0)]
    {:blocks blocks
     :cids (fn [] (mapv #(.parse CID %) (keys @blocks)))
     :put (fn [codec bytes]
            (let [hash-kind (if (= 113 codec)
                              :sha256
                              (if (even? (swap! raw-counter inc)) :sha256 :blake3))
                  cid (b/cid-of codec bytes hash-kind)]
              (swap! blocks assoc (.toString cid) (b/u8 bytes))
              cid))
     :get (fn [cid]
            (let [raw (or (get @blocks (.toString cid)) (m/reject :missing-block))]
              (vec (b/verify-block cid raw))))
     :get-u8 (fn [cid]
               (let [raw (or (get @blocks (.toString cid)) (m/reject :missing-block))]
                 (b/verify-block cid raw)))}))

;; 1. Legacy single-hash SHA-256 CARv2 & parse-cid compatibility (Option B)
(deftest legacy-single-hash-carv2-wire-bytes-preserved
  (let [b1 (vec (js/Buffer.from "legacy-block-1" "utf8"))
        b2 (vec (js/Buffer.from "legacy-block-2" "utf8"))
        d1 (vec (b/sha256-bytes b1))
        d2 (vec (b/sha256-bytes b2))
        c1 (car/cid-bytes car/codec-raw d1)
        c2 (car/cid-bytes car/codec-raw d2)
        legacy (car/carv2-encode {:roots [c1]
                                  :blocks [{:cid c1 :bytes b1} {:cid c2 :bytes b2}]})
        decoded (car/carv2-decode legacy)
        [data-offset _] (car/decode-u64-le legacy 27)
        [data-size _] (car/decode-u64-le legacy 35)
        [index-offset _] (car/decode-u64-le legacy 43)
        index-bytes (subvec legacy index-offset)
        ;; Legacy layout: varint(0x0401) [2B] + u64(0x12) [8B] + u32(40) [4B] + u64(2) [8B] + 2*40B = 102B
        b3-digest (vec (blake/blake3 (b/u8 b1)))
        b3-cid (car/cid-bytes car/codec-raw car/mh-blake3-256 b3-digest)]
    (is (= 51 data-offset))
    (is (= (+ 51 data-size) index-offset))
    (is (= 102 (count index-bytes)))
    (is (= [0x81 0x08 0x12 0 0 0 0 0 0 0 40 0 0 0 2 0 0 0 0 0 0 0]
           (subvec index-bytes 0 22)))
    (is (= 1 (:version decoded)))
    (is (= [c1] (:roots decoded)))
    (is (= 2 (count (:blocks decoded))))
    ;; Legacy parse-cid still refuses BLAKE3; parse-cid-multihash admits both.
    (is (= :awai.fs/unsupported-multihash (:type (err-data #(car/parse-cid b3-cid)))))
    (is (= car/mh-blake3-256 (:mh-code (car/parse-cid-multihash b3-cid))))
    (is (= car/mh-sha2-256 (:mh-code (car/parse-cid-multihash c1))))))

;; 2. Standard IPLD 0x0401 multi-bucket golden vector & layout cross-check
(deftest standard-ipld-0x0401-multihash-golden-vector
  (let [s1-bytes (vec (js/Buffer.from "awai-carv2-golden-sha256-a" "utf8"))
        s2-bytes (vec (js/Buffer.from "awai-carv2-golden-sha256-b" "utf8"))
        b3-bytes (vec (js/Buffer.from "awai-carv2-golden-blake3-c" "utf8"))
        s1-digest (vec (b/sha256-bytes s1-bytes))
        s2-digest (vec (b/sha256-bytes s2-bytes))
        b3-digest (vec (blake/blake3 (b/u8 b3-bytes)))
        c-s1 (car/cid-bytes car/codec-raw car/mh-sha2-256 s1-digest)
        c-s2 (car/cid-bytes car/codec-raw car/mh-sha2-256 s2-digest)
        c-b3 (car/cid-bytes car/codec-raw car/mh-blake3-256 b3-digest)
        ;; Encode with blocks in unsorted order (BLAKE3 first, then SHA-256)
        packed (car/carv2-encode-multihash
                 {:roots [c-s1]
                  :blocks [{:cid c-b3 :bytes b3-bytes}
                           {:cid c-s2 :bytes s2-bytes}
                           {:cid c-s1 :bytes s1-bytes}]})
        packed-via-opt (car/carv2-encode
                         {:roots [c-s1]
                          :blocks [{:cid c-b3 :bytes b3-bytes}
                                   {:cid c-s2 :bytes s2-bytes}
                                   {:cid c-s1 :bytes s1-bytes}]
                          :index-format :ipld-0x0401})
        hdr (car/parse-carv2-header packed {:total-size (count packed)})
        idx-bytes (subvec packed (:index-offset hdr))
        decoded (car/carv2-decode-multihash packed)
        decoded-via-opt (car/carv2-decode packed {:index-format :ipld-0x0401})]
    (is (= packed packed-via-opt))
    (is (= decoded decoded-via-opt))
    ;; Verify 51-byte CARv2 pragma + header layout
    (is (= car/carv2-pragma (subvec packed 0 11)))
    (is (= (vec (repeat 16 0)) (subvec packed 11 27)))
    (is (= 51 (:data-offset hdr)))
    (is (= (+ 51 (:data-size hdr)) (:index-offset hdr)))
    ;; Verify exact standard IPLD 0x0401 multi-bucket layout (go-car runLenBytes = 40 * count):
    ;; varint(0x0401) [2B] + u32le(num-codes=2) [4B]
    ;; + bucket 0 (0x12, num-widths=1, width=40, runLenBytes=80, 2*40B = 104B)
    ;; + bucket 1 (0x1e, num-widths=1, width=40, runLenBytes=40, 1*40B = 64B)
    ;; Total index length = 6 + 104 + 64 = 174B
    (is (= 174 (count idx-bytes)))
    (is (= [0x81 0x08] (subvec idx-bytes 0 2)))
    (is (= [2 0 0 0] (subvec idx-bytes 2 6)))
    ;; Bucket 0 header: mh-code=0x12, num-widths=1, width=40, runLenBytes=80 (2*40)
    (is (= [0x12 0 0 0 0 0 0 0  1 0 0 0  40 0 0 0  80 0 0 0 0 0 0 0]
           (subvec idx-bytes 6 30)))
    ;; Bucket 1 header starts at 6 + 24 + 80 = 110: mh-code=0x1e, num-widths=1, width=40, runLenBytes=40 (1*40)
    (is (= [0x1e 0 0 0 0 0 0 0  1 0 0 0  40 0 0 0  40 0 0 0 0 0 0 0]
           (subvec idx-bytes 110 134)))
    ;; Verify bucket order, runLenBytes, & entry lookup
    (is (= [car/mh-sha2-256 car/mh-blake3-256] (mapv :mh-code (:index-buckets decoded))))
    (is (= [80 40] (mapv :run-len-bytes (:index-buckets decoded))))
    (is (= 3 (count (:index decoded))))
    (is (some? (get (:index decoded) [car/mh-sha2-256 s1-digest])))
    (is (some? (get (:index decoded) [car/mh-sha2-256 s2-digest])))
    (is (some? (get (:index decoded) [car/mh-blake3-256 b3-digest])))
    ;; Pinned 3-block golden vector digests (473B total: 51B header + 248B CARv1 + 174B IPLD 0x0401 index)
    (is (= 473 (count packed)))
    (is (= "0aa16776657273696f6e02000000000000000000000000000000003300000000000000f8000000000000002b01000000000000"
           (car/hex-encode (subvec packed 0 51))))
    (is (= "2b9f19d6f28e3f6c7cbfbef9d85574f7a52f09b6b68962d42cacd052b3d4b17b"
           (sha256-hex idx-bytes)))
    (is (= "e048ffd25eac66d7ca86c7c198e7de490d890babd35a930ff42556cc47997366"
           (sha256-hex packed)))))

;; 2b. Cross-repo byte-for-byte golden vector (app-itonami-yataverse PR #401 / go-car / KOTOBA-984)
(deftest cross-repo-yataverse-870b-golden-vector
  (let [b0 (vec (js/Buffer.from "awai-fs/sha256-block-0" "utf8"))
        b1 (vec (js/Buffer.from "awai-fs/blake3-block-0" "utf8"))
        b2 (vec (js/Buffer.from "awai-fs/sha256-block-1" "utf8"))
        b3 (vec (js/Buffer.from "awai-fs/blake3-block-1" "utf8"))
        c-b0 (car/cid-bytes car/codec-raw car/mh-sha2-256 (vec (b/sha256-bytes b0)))
        c-b1 (car/cid-bytes car/codec-raw car/mh-blake3-256 (vec (blake/blake3 (b/u8 b1))))
        c-b2 (car/cid-bytes car/codec-raw car/mh-sha2-256 (vec (b/sha256-bytes b2)))
        c-b3 (car/cid-bytes car/codec-raw car/mh-blake3-256 (vec (blake/blake3 (b/u8 b3))))
        root-bytes (car/cbor-encode {"blake3_links" [{:tag 42 :bytes c-b1} {:tag 42 :bytes c-b3}]
                                     "schema" "awai.carv2-multihash.golden/v1"
                                     "sha256_links" [{:tag 42 :bytes c-b0} {:tag 42 :bytes c-b2}]})
        c-root (car/cid-bytes car/codec-dag-cbor car/mh-sha2-256 (vec (b/sha256-bytes root-bytes)))
        ;; Verify exact CIDs against app-itonami-yataverse golden vector
        _ (do
            (is (= "bafyreie25npnqsfkt7jgpaill4pl5feci5k7dgpbgmkbujugyisyuwq4ii" (car/cid-str c-root)))
            (is (= "bafkreigmwem2455erd6qdqdjjrexhr6ys3ik3h2u5cy4h5m6kw6ggjhkl4" (car/cid-str c-b0)))
            (is (= "bafkr4iemlekvqnlmokjxf4ujno4f3pekuujiwpehugrm44nizidxeds4ru" (car/cid-str c-b1)))
            (is (= "bafkreid4nwsukze6cm2snpy6m5r736zrhygul3oppy7aek62d77osgwitu" (car/cid-str c-b2)))
            (is (= "bafkr4idad4zom5u7pus7xb3wxrm6zyqz72ndemab6c2zznmwqqhxahfxgm" (car/cid-str c-b3))))
        ;; Encode via awai.fs.car/carv2-encode-multihash
        packed (car/carv2-encode-multihash
                 {:roots [c-root]
                  :blocks [{:cid c-root :bytes root-bytes}
                           {:cid c-b0 :bytes b0}
                           {:cid c-b1 :bytes b1}
                           {:cid c-b2 :bytes b2}
                           {:cid c-b3 :bytes b3}]})
        hdr (car/parse-carv2-header packed {:total-size (count packed)})
        idx-bytes (subvec packed (:index-offset hdr))
        ;; Also encode via awai.wnfs.pack-v2/encode-carv2-pack-u8 and assert byte-for-byte identity
        cid-root (.decode CID (b/u8 c-root))
        cid-b0 (.decode CID (b/u8 c-b0))
        cid-b1 (.decode CID (b/u8 c-b1))
        cid-b2 (.decode CID (b/u8 c-b2))
        cid-b3 (.decode CID (b/u8 c-b3))
        block-map {(.toString cid-root) (b/u8 root-bytes)
                   (.toString cid-b0) (b/u8 b0)
                   (.toString cid-b1) (b/u8 b1)
                   (.toString cid-b2) (b/u8 b2)
                   (.toString cid-b3) (b/u8 b3)}
        v2-res (pack2/encode-carv2-pack-u8
                 {:get-u8 (fn [cid] (get block-map (.toString cid)))}
                 [cid-root cid-b0 cid-b1 cid-b2 cid-b3]
                 cid-root)]
    ;; Exact byte-for-byte match against app-itonami-yataverse PR #401 870B golden vector
    (is (= 870 (count packed)))
    (is (= {:characteristics 0 :data-offset 51 :data-size 565 :index-offset 616} hdr))
    (is (= 254 (count idx-bytes)))
    (is (= "880581688409b15fc05f3d961503f1105825e4fe5e5ae86932e50fecbb713555"
           (sha256-hex idx-bytes)))
    (is (= "1663465bf0e4454d35f857ece49df364324bc45ec5cc6c4a314878867ddda64b"
           (sha256-hex packed)))
    (is (= packed (vec (:bytes v2-res))))
    ;; Round-trip every block (SHA-256 + BLAKE3) via open-carv2-pack-range
    (let [opened (pack2/open-carv2-pack-range
                   (fn [s e] (.subarray (:bytes v2-res) s e))
                   (.-length (:bytes v2-res))
                   cid-root)]
      (try
        (is (= [car/mh-sha2-256 car/mh-blake3-256] (mapv :mh-code (:buckets (:index opened)))))
        (is (= [120 80] (mapv :run-len-bytes (:buckets (:index opened)))))
        (is (= [3 2] (mapv :count (:buckets (:index opened)))))
        (is (= root-bytes ((:get opened) cid-root)))
        (is (= b0 ((:get opened) cid-b0)))
        (is (= b1 ((:get opened) cid-b1)))
        (is (= b2 ((:get opened) cid-b2)))
        (is (= b3 ((:get opened) cid-b3)))
        (finally ((:close opened)))))))

;; 3. SHA-256-only WNFS tree -> write-carv2-pack! -> open-carv2-pack-range -> partial read + telemetry
(deftest sha256-wnfs-tree-carv2-range-partial-read
  (with-tmp-dir
    (fn [root]
      (let [loose (path/join root "loose")
            store (b/disk-store loose {:cid-hash :sha256})
            target-data (deterministic-bytes 101 120000)
            files (into {["dir" "target.bin"] (tree/u8-source target-data)}
                        (for [i (range 8)]
                          [["bulk" (str "file-" i ".bin")]
                           (tree/u8-source (deterministic-bytes (+ 200 i) 180000))]))
            sealed (tree/seal-tree store (setup) files 0)
            cids (mapv #(.parse CID %) (fs/readdirSync loose))
            car-path (path/join root "sha256.carv2")
            meta (pack2/write-carv2-pack! store cids (:forest sealed) car-path)]
        (is (every? #(= 18 (.-code (.-multihash %))) cids))
        (is (= (count cids) (:blocks meta)))
        (fs/rmSync loose #js {:recursive true})
        ;; Read via instrumented Range reader over the written file bytes
        (let [pack-u8 (js/Uint8Array.from (fs/readFileSync car-path))
              {:keys [stats size range-get]} (instrumented-u8-range pack-u8)
              packed (pack2/open-carv2-pack-range range-get size (:forest sealed))]
          (try
            (is (= [car/mh-sha2-256] (mapv :mh-code (:buckets (:index packed)))))
            (let [forest (wire/open-forest packed (:forest sealed))
                  got-sha (read-file-sha packed forest (:access sealed) ["dir" "target.bin"])]
              (is (= (sha256-hex target-data) got-sha))
              ;; Partial Range telemetry: read 1 file out of 9 -> fetch far less than whole pack!
              (is (< (:bytes @stats) (quot size 3))
                  (str "expected partial Range fetch < 1/3 of pack, got " (:bytes @stats) " / " size))
              (is (< (:reads @stats) (count cids))))
            ;; Also confirm compatibility with eager wire/load-forest
            (let [eager-forest (wire/load-forest packed (:forest sealed))]
              (is (= (sha256-hex target-data)
                     (read-file-sha packed eager-forest (:access sealed) ["dir" "target.bin"]))))
            (finally ((:close packed)))))
        ;; Also verify file-range-reader convenience helper
        (let [fr (pack2/file-range-reader car-path)
              packed (pack2/open-carv2-pack-range (:range-get fr) (:size fr) (:forest sealed)
                                                  {:close (:close fr)})]
          (try
            (let [forest (wire/open-forest packed (:forest sealed))]
              (is (= (sha256-hex target-data)
                     (read-file-sha packed forest (:access sealed) ["dir" "target.bin"]))))
            (finally ((:close packed)))))))))

;; 4. BLAKE3-only WNFS tree -> write-carv2-pack! -> open-carv2-pack-range -> partial read + telemetry
(deftest blake3-wnfs-tree-carv2-range-partial-read
  (with-tmp-dir
    (fn [root]
      (let [loose (path/join root "loose")
            store (b/disk-store loose {:cid-hash :blake3})
            target-data (deterministic-bytes 303 95000)
            files (into {["docs" "target-b3.bin"] (tree/u8-source target-data)}
                        (for [i (range 8)]
                          [["bulk" (str "b3-" i ".bin")]
                           (tree/u8-source (deterministic-bytes (+ 400 i) 180000))]))
            sealed (tree/seal-tree store (setup) files 0)
            cids (mapv #(.parse CID %) (fs/readdirSync loose))
            car-path (path/join root "blake3.carv2")]
        (is (every? #(= 30 (.-code (.-multihash %))) cids))
        (pack2/write-carv2-pack! store cids (:forest sealed) car-path)
        (fs/rmSync loose #js {:recursive true})
        (let [pack-u8 (js/Uint8Array.from (fs/readFileSync car-path))
              {:keys [stats size range-get]} (instrumented-u8-range pack-u8)
              packed (pack2/open-carv2-pack-range range-get size (:forest sealed))]
          (try
            (is (= [car/mh-blake3-256] (mapv :mh-code (:buckets (:index packed)))))
            (let [forest (wire/open-forest packed (:forest sealed))
                  got-sha (read-file-sha packed forest (:access sealed) ["docs" "target-b3.bin"])]
              (is (= (sha256-hex target-data) got-sha))
              (is (< (:bytes @stats) (quot size 3))
                  (str "expected partial BLAKE3 Range fetch < 1/3 of pack, got " (:bytes @stats) " / " size)))
            (finally ((:close packed)))))))))

;; 5. Mixed SHA-256 + BLAKE3 WNFS tree -> CARv2 0x0401 multi-bucket pack -> Range partial read
(deftest mixed-sha256-and-blake3-wnfs-tree-carv2-range-roundtrip
  (with-tmp-dir
    (fn [root]
      (let [store (mixed-mem-store)
            target-data (deterministic-bytes 505 320000) ; spans 2 external blocks (1 sha256 + 1 blake3!)
            files (into {["mixed" "dual.bin"] (tree/u8-source target-data)}
                        (for [i (range 6)]
                          [["other" (str "m-" i ".bin")]
                           (tree/u8-source (deterministic-bytes (+ 600 i) 200000))]))
            sealed (tree/seal-tree store (setup) files 0)
            cids ((:cids store))
            codes (set (map #(.-code (.-multihash %)) cids))
            car-path (path/join root "mixed.carv2")]
        (is (= #{18 30} codes) "tree must contain both SHA-256 (0x12) and BLAKE3 (0x1e) CIDs")
        (pack2/write-carv2-pack! store cids (:forest sealed) car-path)
        (let [pack-u8 (js/Uint8Array.from (fs/readFileSync car-path))
              {:keys [stats size range-get]} (instrumented-u8-range pack-u8)
              packed (pack2/open-carv2-pack-range range-get size (:forest sealed))]
          (try
            ;; Multi-bucket order MUST be strictly ascending: [0x12, 0x1e]
            (is (= [car/mh-sha2-256 car/mh-blake3-256]
                   (mapv :mh-code (:buckets (:index packed)))))
            (let [forest (wire/open-forest packed (:forest sealed))
                  got-sha (read-file-sha packed forest (:access sealed) ["mixed" "dual.bin"])]
              (is (= (sha256-hex target-data) got-sha))
              (is (< (:bytes @stats) (quot size 2))
                  (str "expected partial mixed Range fetch < 1/2 of pack, got " (:bytes @stats) " / " size)))
            ;; Eager load-forest also resolves cleanly over the mixed CARv2 Range pack
            (let [eager (wire/load-forest packed (:forest sealed))]
              (is (= (sha256-hex target-data)
                     (read-file-sha packed eager (:access sealed) ["mixed" "dual.bin"]))))
            (finally ((:close packed)))))))))

;; 6. Atomic write safety (interrupted write leaves no artifact, never clobbers target)
(deftest carv2-atomic-write-never-publishes-partial-or-clobbers
  (with-tmp-dir
    (fn [root]
      (let [bytes (js/Uint8Array.from [1 2 3 4])
            cid (b/cid-of 113 bytes :blake3)
            target (path/join root "atomic.carv2")
            failing-store {:get (fn [_] (throw (js/Error. "injected read failure")))}]
        (is (not= ::no-throw (err-data #(pack2/write-carv2-pack! failing-store [cid] cid target))))
        (is (false? (fs/existsSync target)))
        (is (= [] (vec (fs/readdirSync root))))
        ;; Existing file must never be overwritten
        (fs/writeFileSync target "keep-me")
        (is (not= ::no-throw (err-data #(pack2/write-carv2-pack! {:get-u8 (fn [_] bytes)} [cid] cid target))))
        (is (= "keep-me" (fs/readFileSync target "utf8")))))))

;; 7. Negative controls: tamper (BLAKE3 & SHA-256), wrong trusted root, bad header/index, Range attacks
(deftest negative-controls-tamper-and-range-attacks
  (let [s-data (deterministic-bytes 701 4096)
        b3-data (deterministic-bytes 702 4096)
        s-cid (b/cid-of 85 s-data :sha256)
        b3-cid (b/cid-of 85 b3-data :blake3)
        root-data (b/encode-u8 #js {:ok true})
        root-cid (b/cid-of 113 root-data :sha256)
        blocks {(.toString root-cid) root-data
                (.toString s-cid) s-data
                (.toString b3-cid) b3-data}
        store {:get-u8 (fn [cid] (get blocks (.toString cid)))}
        {:keys [bytes data-offset index-offset]} (pack2/encode-carv2-pack-u8 store [root-cid s-cid b3-cid] root-cid)
        total (.-length bytes)
        mk-range (fn [buf] (fn [s e] (.subarray buf s e)))]

    (testing "1-bit tamper in SHA-256 block fails closed with :cid-mismatch"
      (let [tampered (js/Uint8Array.from bytes)
            opened (pack2/open-carv2-pack-range (mk-range tampered) total root-cid)
            s-off (get (:entries (:index opened)) [car/mh-sha2-256 (vec (.-digest (.-multihash s-cid)))])
            ;; Flip 1 bit deep inside the SHA-256 block body
            flip-at (+ data-offset s-off 60)]
        (aset tampered flip-at (bit-xor 1 (aget tampered flip-at)))
        (is (= :cid-mismatch (:code (err-data #((:get-u8 opened) s-cid)))))
        ;; Untampered BLAKE3 block still verifies
        (is (= (sha256-hex b3-data) (sha256-hex ((:get-u8 opened) b3-cid))))))

    (testing "1-bit tamper in BLAKE3 block fails closed with :cid-mismatch"
      (let [tampered (js/Uint8Array.from bytes)
            opened (pack2/open-carv2-pack-range (mk-range tampered) total root-cid)
            b3-off (get (:entries (:index opened)) [car/mh-blake3-256 (vec (.-digest (.-multihash b3-cid)))])
            flip-at (+ data-offset b3-off 60)]
        (aset tampered flip-at (bit-xor 1 (aget tampered flip-at)))
        (is (= :cid-mismatch (:code (err-data #((:get-u8 opened) b3-cid)))))
        (is (= (sha256-hex s-data) (sha256-hex ((:get-u8 opened) s-cid))))))

    (testing "wrong trusted root CID fails closed (both absent CID and non-root in-pack CID)"
      (let [bogus-root (b/cid-of 113 (b/encode-u8 #js {:bogus true}) :sha256)]
        (is (= :missing-forest-root
               (:code (err-data #(pack2/open-carv2-pack-range (mk-range bytes) total bogus-root)))))
        (is (= :untrusted-pack-root
               (:code (err-data #(pack2/open-carv2-pack-range (mk-range bytes) total s-cid)))))))

    (testing "non-zero CARv2 characteristics fails closed"
      (let [bad (js/Uint8Array.from bytes)]
        (aset bad 11 1)
        (is (= :awai.fs/bad-car
               (:type (err-data #(pack2/open-carv2-pack-range (mk-range bad) total root-cid)))))))

    (testing "truncated index fails closed"
      (let [trunc-len (- total 5)
            trunc (js/Uint8Array.from (.subarray bytes 0 trunc-len))]
        (is (= :awai.fs/bad-car-index
               (:type (err-data #(pack2/open-carv2-pack-range (mk-range trunc) trunc-len root-cid)))))))

    (testing "oversized Range response fails closed"
      (let [bloated-range (fn [s e]
                            (let [chunk (.subarray bytes s e)
                                  out (js/Uint8Array. (inc (.-length chunk)))]
                              (.set out chunk 0)
                              out))]
        (is (= :oversized-range-response
               (:code (err-data #(pack2/open-carv2-pack-range bloated-range total root-cid)))))))

    (testing "truncated Range response fails closed"
      (let [short-range (fn [s e] (.subarray bytes s (dec e)))]
        (is (= :truncated-range-response
               (:code (err-data #(pack2/open-carv2-pack-range short-range total root-cid)))))))

    (testing "max-index-bytes and max-records bounds fail closed"
      (is (= :pack-index-bound
             (:code (err-data #(pack2/open-carv2-pack-range (mk-range bytes) total root-cid
                                                            {:max-index-bytes 16})))))
      (is (= :awai.fs/bad-car-index
             (:type (err-data #(pack2/open-carv2-pack-range (mk-range bytes) total root-cid
                                                            {:max-records 2}))))))

    (testing "closed pack rejects further reads"
      (let [opened (pack2/open-carv2-pack-range (mk-range bytes) total root-cid)]
        ((:close opened))
        (is (= :closed-pack (:code (err-data #((:get-u8 opened) s-cid)))))))))

;; 8. Direct 0x0401 index decoder negative controls (all structural/ordering violations)
(deftest multihash-index-0x0401-decoder-negative-controls
  (let [d-lo (vec (concat [0x01] (repeat 31 0)))
        d-hi (vec (concat [0x02] (repeat 31 0)))
        mk-bucket-raw (fn [code num-widths width run-len-bytes entries]
                        (concat (car/encode-u64-le code)
                                (car/encode-u32-le num-widths)
                                (car/encode-u32-le width)
                                (car/encode-u64-le run-len-bytes)
                                (mapcat (fn [[d off]] (concat d (car/encode-u64-le off))) entries)))
        mk-bucket (fn [code num-widths width entries]
                    (mk-bucket-raw code num-widths width (* width (count entries)) entries))
        mk-index (fn [num-codes & buckets]
                   (vec (concat (car/encode-uvarint 0x0401)
                                (car/encode-u32-le num-codes)
                                (apply concat buckets))))]

    (testing "num-codes == 0 refused"
      (is (= :awai.fs/bad-car-index
             (:type (err-data #(car/decode-multihash-index (mk-index 0)))))))

    (testing "unknown multihash code refused"
      (is (= :awai.fs/unsupported-multihash
             (:type (err-data #(car/decode-multihash-index
                                 (mk-index 1 (mk-bucket 0x13 1 40 [[d-lo 10]]))))))))

    (testing "unsorted multihash buckets (0x1e before 0x12) refused"
      (is (= :awai.fs/bad-car-index
             (:type (err-data #(car/decode-multihash-index
                                 (mk-index 2
                                           (mk-bucket 0x1e 1 40 [[d-lo 10]])
                                           (mk-bucket 0x12 1 40 [[d-hi 20]]))))))))

    (testing "duplicate multihash bucket (0x12 twice) refused"
      (is (= :awai.fs/bad-car-index
             (:type (err-data #(car/decode-multihash-index
                                 (mk-index 2
                                           (mk-bucket 0x12 1 40 [[d-lo 10]])
                                           (mk-bucket 0x12 1 40 [[d-hi 20]]))))))))

    (testing "width != 40 refused"
      (is (= :awai.fs/bad-car-index
             (:type (err-data #(car/decode-multihash-index
                                 (mk-index 1 (mk-bucket 0x12 1 36 [[(subvec d-lo 0 28) 10]]))))))))

    (testing "num-widths != 1 refused"
      (is (= :awai.fs/bad-car-index
             (:type (err-data #(car/decode-multihash-index
                                 (mk-index 1 (mk-bucket 0x12 2 40 [[d-lo 10]]))))))))

    (testing "unsorted entries inside a bucket refused"
      (is (= :awai.fs/bad-car-index
             (:type (err-data #(car/decode-multihash-index
                                 (mk-index 1 (mk-bucket 0x12 1 40 [[d-hi 20] [d-lo 10]]))))))))

    (testing "duplicate digest entry inside a bucket refused"
      (is (= :awai.fs/bad-car-index
             (:type (err-data #(car/decode-multihash-index
                                 (mk-index 1 (mk-bucket 0x12 1 40 [[d-lo 10] [d-lo 20]]))))))))

    (testing "trailing garbage after index refused"
      (let [valid (mk-index 1 (mk-bucket 0x12 1 40 [[d-lo 10]]))]
        (is (= 1 (:record-count (car/decode-multihash-index valid))))
        (is (= :awai.fs/bad-car-index
               (:type (err-data #(car/decode-multihash-index (conj valid 0))))))))

    (testing "runLenBytes == 0 and runLenBytes % 40 != 0 refused (rejects legacy count encoding)"
      (is (= :awai.fs/bad-car-index
             (:type (err-data #(car/decode-multihash-index
                                 (mk-index 1 (mk-bucket-raw 0x12 1 40 0 [])))))))
      (is (= :awai.fs/bad-car-index
             (:type (err-data #(car/decode-multihash-index
                                 (mk-index 1 (mk-bucket-raw 0x12 1 40 1 [[d-lo 10]])))))))
      (is (= :awai.fs/bad-car-index
             (:type (err-data #(car/decode-multihash-index
                                 (mk-index 1 (mk-bucket-raw 0x12 1 40 41 [[d-lo 10]]))))))))

    (testing "declared count mismatch / truncated index refused"
      (let [valid (mk-index 1 (mk-bucket 0x12 1 40 [[d-lo 10] [d-hi 20]]))]
        (is (= :awai.fs/bad-car-index
               (:type (err-data #(car/decode-multihash-index (subvec valid 0 (- (count valid) 10)))))))))

    (testing "carv2-decode-multihash refuses truncated header, non-zero characteristics, and unindexed trailing bytes"
      (let [b1 (vec (js/Buffer.from "blk" "utf8"))
            c1 (car/cid-bytes car/codec-raw car/mh-blake3-256 (vec (blake/blake3 (b/u8 b1))))
            no-idx (car/carv2-encode-multihash {:roots [c1] :blocks [{:cid c1 :bytes b1}] :index? false})]
        (is (= :awai.fs/truncated-car (:type (err-data #(car/carv2-decode-multihash (subvec no-idx 0 20))))))
        (is (= :awai.fs/bad-car (:type (err-data #(car/carv2-decode-multihash (assoc no-idx 15 1))))))
        (is (= :awai.fs/bad-car (:type (err-data #(car/carv2-decode-multihash (conj no-idx 0))))))
        (is (= 1 (count (:blocks (car/carv2-decode-multihash no-idx)))))))))
