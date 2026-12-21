(ns awai.graph.drive
  "awai-graph-v1 file store: commits of a path tree, and the heads that name them. See docs/awai-graph-v1.md.
  File sources are those of `awai.wnfs.private-tree` ({:size :read-block}, optionally :mtime, :mode and :file, the path of
  a file with the same bytes, which lets threads read it."
  (:require [clojure.string :as str]
            [awai.wnfs.model :as m]
            [awai.wnfs.blocks :as b]
            [awai.graph.object :as o]
            [awai.graph.tree :as t]
            [awai.graph.pool :as pool]
            [awai.graph.tags :as tags]
            #?(:cljs ["node:crypto" :as crypto])
            #?(:cljs ["node:fs" :as fs])
            #?(:cljs ["node:path" :as path])))

#?(:cljs
   (do
     (def max-inline 512)
     (def ^:private list-refs 4000)
     (def ^:private pool-chunks 64) ; fewer are not worth starting threads for
     (defn- pool-for [ctx n] (when (and (:pool ctx) (>= n pool-chunks)) @(:pool ctx)))

     (defn- chunk-count [size] (if (<= size max-inline) 0 (js/Math.ceil (/ size m/max-plaintext-block))))
     (defn- read-chunk [{:keys [size read-block]} i]
       (b/u8 (m/sized (read-block i) (min m/max-plaintext-block (- size (* i m/max-plaintext-block))))))
     (defn- chunk-job
       "Chunk i, or a file for a thread to read it from. Only a file of one chunk: between two reads by name, another
  file could take the name."
       [{:keys [size file] :as source} i]
       (if (and file (<= size m/max-plaintext-block)) {:file file :size size} (read-chunk source i)))
     (defn- put-all-chunks!
       "The refs of every chunk of `sources`, one after another."
       [ctx sources]
       (let [counts (mapv #(chunk-count (:size %)) sources) n (reduce + counts) pool (pool-for ctx n)]
         (if pool
           ;; Asked for in order, so a cursor is enough.
           (let [file (volatile! 0) chunk (volatile! 0)]
             (pool/put-chunks! pool ctx n
                               (fn [_]
                                 (loop [] (when (= @chunk (nth counts @file)) (vswap! file inc) (vreset! chunk 0) (recur)))
                                 (let [i @chunk] (vswap! chunk inc) (chunk-job (nth sources @file) i)))))
           (vec (mapcat (fn [source n] (mapv #(o/put-chunk! ctx (read-chunk source %)) (range n))) sources counts)))))
     (defn- store-contents!
       "The stored content of each source, in order."
       [ctx sources]
       (doseq [{:keys [size read-block]} sources]
         (when-not (and (m/bounded-int? size) (fn? read-block) (<= size (* 2000 list-refs m/max-plaintext-block)))
           (m/reject :file-source-bound)))
       (let [sealed-ref (fn [{[refs i] :sealed}] (nth (or @refs (m/reject :unfinished-sealer)) i))
             refs (put-all-chunks! ctx (remove :sealed sources))]
         (loop [left (seq sources) at 0 done []]
           (if-not left
             done
             (let [source (first left) size (:size source) n (if (:sealed source) 0 (chunk-count size)) mine (subvec refs at (+ at n))]
               (recur (next left) (+ at n)
                      (conj done
                            (cond
                              (:sealed source) #js [0 #js [(sealed-ref source)]]
                              (zero? size) (js/Uint8Array. 0)
                              (zero? n) (js/Uint8Array.from (read-chunk source 0))
                              (<= n 8) #js [0 (into-array mine)]
                              :else #js [1 (into-array (map #(o/put! ctx "list" (js/Buffer.concat (into-array %)))
                                                            (partition-all list-refs mine)))]))))))))

     (defn- chunk-refs [ctx content]
       (if (zero? (aget content 0))
         (seq (aget content 1))
         (mapcat (fn [ref]
                   (let [bytes (o/fetch ctx "list" ref)]
                     (when-not (and (zero? (mod (.-length bytes) o/ref-size))
                                    (<= 1 (/ (.-length bytes) o/ref-size) list-refs))
                       (m/reject :invalid-list))
                     (map #(.subarray bytes (* o/ref-size %) (* o/ref-size (inc %))) (range (/ (.-length bytes) o/ref-size)))))
                 (aget content 1))))

     (defn- bytes-equal? [a b] (zero? (.compare js/Buffer a b)))
     (defn- load-commit [ctx ref]
       (let [value (o/decode (o/fetch ctx "commit" ref))]
         (when-not (and (array? value) (= 7 (.-length value)) (or (= 1 (aget value 0)) (= 2 (aget value 0)))
                        (every? #(m/bounded-int? (aget value %)) [1 2 5]) (pos? (aget value 1)))
           (m/reject :invalid-commit))
         (let [[_ sequence time root parent files log] value]
           (when root (o/admit-ref root))
           (when parent (o/admit-ref parent))
           (when log (o/admit-ref log))
           (when-not (and (= (some? root) (pos? files)) (= (some? parent) (> sequence 1))) (m/reject :invalid-commit))
           {:ref ref :version (aget value 0) :sequence sequence :time time :root root :parent parent :files files :tags log})))

     ;; A drive is {:ctx :dir}; a head is a commit map, or nil for an empty drive.
     (defn- head-name [n] (str "head-" (.padStart (str n) 8 "0")))
     (defn- head-numbers [dir] (sort (keep #(some-> (re-matches #"head-(\d{8})" %) second js/Number) (fs/readdirSync dir))))

     (defn open-drive
       "`store` is a block store (normally `batch-store`), `dir` an existing directory for heads.
  With `:spawn` (see `awai.graph.pool`), large files are sealed and opened on `:threads` threads, started on first use."
       ([store dir secret] (open-drive store dir secret {}))
       ([store dir secret {:keys [spawn threads timeout-ms] :or {threads 4 timeout-ms pool/default-timeout-ms}}]
        (when-not (.isDirectory (fs/lstatSync dir)) (m/reject :invalid-store-root))
        (let [ctx (o/context store secret)]
          {:ctx (if spawn (assoc ctx :pool (delay (pool/start ctx spawn threads timeout-ms))) ctx) :dir (fs/realpathSync dir)})))
     (defn start-threads!
       "Starts the drive's threads now, if it has any, for a caller that knows a large save is coming."
       [{:keys [ctx]}]
       (some-> (:pool ctx) deref) nil)
     (defn sealer
       "Stores small files' contents on the drive's threads while the caller is still finding more. (add! source) gives the
  source to pass to `commit!` instead; (finish!) comes before that, and (close!) must end it. A caller that never
  commits leaves only unreferenced objects."
       [{:keys [ctx]}]
       (let [waiting (volatile! []) pool-sealer (volatile! nil) count* (volatile! 0) refs (volatile! nil)
             put! (fn [source] ((:put! @pool-sealer) (select-keys source [:file :size])))]
         {:add! (fn [{:keys [file size] :as source}]
                  (if-not (and (:pool ctx) file (< max-inline size (inc m/max-plaintext-block)))
                    source
                    (let [i @count*]
                      (vswap! count* inc)
                      (if @pool-sealer (put! source) (vswap! waiting conj source))
                      (when (and (nil? @pool-sealer) (= pool-chunks (count @waiting)))
                        (vreset! pool-sealer (pool/sealer @(:pool ctx) ctx))
                        (doseq [source @waiting] (put! source)))
                      (assoc source :sealed [refs i]))))
          ;; Too few for threads: one by one, here.
          :finish! (fn []
                     (if-let [{:keys [finish! close!]} @pool-sealer]
                       (do (vreset! refs (finish!)) (close!))
                       (vreset! refs (mapv #(o/put-chunk! ctx (read-chunk % 0)) @waiting)))
                     nil)
          :close! (fn [] (some-> @pool-sealer :close! (apply [])) nil)}))
     (defn close!
       "Ends the drive's threads. Does not close the block store."
       [{:keys [ctx]}]
       (when (some-> (:pool ctx) realized?) (pool/close! @(:pool ctx))))

     (defn head
       "The newest saved commit, or nil. `:min-sequence` is the last sequence the caller saw: anything older is refused."
       ([drive] (head drive {}))
       ([{:keys [ctx dir]} {:keys [min-sequence] :or {min-sequence 0}}]
        (let [n (or (last (head-numbers dir)) 0)]
          (when (< n min-sequence) (m/reject :head-rollback))
          (when (pos? n)
            (let [fd (fs/openSync (path/join dir (head-name n)) (bit-or (.-O_RDONLY fs/constants) (.-O_NOFOLLOW fs/constants)))
                  bytes (try (fs/readFileSync fd) (finally (fs/closeSync fd)))
                  commit (load-commit ctx (o/admit-ref (o/open-head ctx (head-name n) bytes)))]
              (when-not (= n (:sequence commit)) (m/reject :head-sequence))
              commit)))))

     (def disk-io
       "Durability steps for heads, replaceable by fault-injection tests."
       {:write (fn [fd bytes] (fs/writeFileSync fd bytes))
        :sync (fn [fd] (fs/fsyncSync fd))
        :publish (fn [temp target] (fs/linkSync temp target))
        :sync-dir (fn [dir] (let [fd (fs/openSync dir "r")] (try (fs/fsyncSync fd) (finally (fs/closeSync fd)))))})

     (defn- save-head! [{:keys [ctx dir io] :or {io disk-io}} {:keys [ref sequence]}]
       (let [name (head-name sequence)
             temp (path/join dir (str ".head-" (crypto/randomUUID)))
             fd (fs/openSync temp "wx" 384)]
         (try
           (try ((:write io) fd (o/seal-head ctx name ref)) ((:sync io) fd) (finally (fs/closeSync fd)))
           (try ((:publish io) temp (path/join dir name))
                (catch :default e (if (= "EEXIST" (.-code e)) (m/reject :head-conflict) (throw e))))
           ((:sync-dir io) dir)
           (finally (fs/unlinkSync temp)))))

     (defn- ancestors-of [path]
       (let [parts (str/split path #"/" -1)] (map #(str/join "/" (take % parts)) (range 1 (count parts)))))
     (defn- directories-of
       "As `ancestors-of` for many paths, but quickly: a JS Set."
       [paths]
       (let [dirs (js/Set.)]
         (doseq [path paths]
           (loop [i (.lastIndexOf path "/")]
             (when (pos? i)
               (let [dir (.substring path 0 i)]
                 (when-not (.has dirs dir) ; its own ancestors are in already
                   (.add dirs dir)
                   (recur (.lastIndexOf dir "/")))))))
         dirs))
     (defn- refuse-conflicts!
       "No path may be both a file and a directory."
       [ctx root edits]
       (let [added (keys (filter second edits))
             file? (fn [path] (if (contains? edits path) (some? (get edits path)) (some? (t/lookup ctx root path))))
             dirs (directories-of added)]
         (.forEach dirs #(when (file? %) (m/reject :path-conflict)))
         (when root
           (doseq [path added :when (not (t/lookup ctx root path))]
             (let [under (str path "/")]
               (when (some #(not (and (contains? edits %) (nil? (get edits %))))
                           (take-while #(str/starts-with? % under) (map #(aget % 0) (t/entries ctx root under))))
                 (m/reject :path-conflict)))))))

     (defn commit!
       "Saves `changes` (path -> source, or nil to remove) on top of `base` (a head, or nil). Returns the new head once
  it is durable. Refused with :head-conflict if another commit already followed `base`.
  `:tags` is [[path tag add?] ...], applied in order, for files that exist after the changes. Removing a file removes
  its tags."
       ([drive base changes time] (commit! drive base changes time {}))
       ([{:keys [ctx dir] :as drive} base changes time {tag-changes :tags}]
       (when-not (and (map? changes) (m/bounded-int? time)) (m/reject :invalid-changes))
       (doseq [[path {:keys [mtime mode] :or {mtime 0 mode 0} :as source}] changes]
         (t/admit-path path)
         (when (and source (not (and (m/bounded-int? mtime) (m/bounded-int? mode)))) (m/reject :invalid-changes)))
       (let [root (:root base) sequence (inc (or (:sequence base) 0))
             ;; Cheap early refusal; publishing the head is what actually decides.
             _ (when (fs/existsSync (path/join dir (head-name sequence))) (m/reject :head-conflict))
             existing (if root (into #{} (filter (fn [pp] (let [e (t/lookup ctx root pp)] (and e (not (t/whiteout-entry? e))))) (keys changes))) #{})
             _ (doseq [[path source] changes] (when-not (or source (contains? existing path)) (m/reject :missing-path)))
             _ (refuse-conflicts! ctx root changes)
             added (vec (filter second changes))
             symlink-added (filter (fn [[_ source]] (:symlink source)) added)
             whiteout-added (filter (fn [[_ source]] (:whiteout source)) added)
             _ (doseq [[_ source] symlink-added] (t/admit-symlink-target (:symlink source)))
             file-added (remove (fn [[_ source]] (or (:symlink source) (:whiteout source))) added)
             has-symlink-change? (boolean (seq symlink-added))
             has-whiteout-change? (boolean (seq whiteout-added))
             edits (into (into (sorted-map) (remove second) changes)
                         (concat
                          (map (fn [[path source] content]
                                 [path #js [path (:size source) (or (:mtime source) 0) (or (:mode source) 420) content]])
                               file-added (store-contents! ctx (mapv second file-added)))
                          (map (fn [[path source]]
                                 (let [target (:symlink source)]
                                   [path #js [path (js/Buffer.byteLength target "utf8") (or (:mtime source) 0) (or (:mode source) 511) target 1]]))
                               symlink-added)
                          (map (fn [[path _]] [path (t/whiteout-entry path)]) whiteout-added)))
             root (if (seq edits) (t/edit ctx root edits) root)
             files (+ (or (:files base) 0) (- (count (filter (fn [[_ src]] (and src (not (:whiteout src)))) changes)) (count existing)))
             root (when (pos? files) root)
             cleared (when (:tags base) (for [[path source] changes :when (nil? source)] [path nil false]))
             tagged (mapv (fn [[path tag add?]]
                            (when-not (if (contains? changes path) (let [v (get changes path)] (and v (not (:whiteout v)))) (let [e (t/lookup ctx root (t/admit-path path))] (and e (not (t/whiteout-entry? e)))))
                              (m/reject :missing-path))
                            [path (tags/admit-tag tag) (boolean add?)])
                          tag-changes)
             log (tags/append! ctx (:tags base) (concat cleared tagged))
             version (if (or (= 2 (:version base)) has-symlink-change? has-whiteout-change?) 2 1)
             ref (o/put! ctx "commit" (o/encode #js [version sequence time root (or (:ref base) nil) files (or log nil)]))]
         (when-let [commit (:commit (:store ctx))] (commit))
         (let [saved {:ref ref :version version :sequence sequence :time time :root root :parent (:ref base) :files files :tags log}]
           (save-head! drive saved)
           saved))))

     (defn parent [{:keys [ctx]} head] (when-let [ref (:parent head)] (load-commit ctx ref)))

     (defn- entry-map [entry]
       (let [kind (t/entry-kind entry)]
         (cond-> {:path (aget entry 0) :size (aget entry 1) :mtime (aget entry 2) :mode (aget entry 3)}
           (= 1 kind) (assoc :kind kind :symlink true :target (aget entry 4))
           (= 2 kind) (assoc :kind kind :whiteout true))))
     (defn stat [{:keys [ctx]} head path]
       (let [e (t/lookup ctx (:root head) (t/admit-path path))] (when (and e (not (t/whiteout-entry? e))) (entry-map e))))
     (defn each-file
       "Calls (f path size mtime mode) for every file, in order. Faster than `files` for a whole drive."
       [{:keys [ctx]} head f]
       (t/walk-nodes ctx (:root head) (constantly true)
                     (fn [entry] (when-not (t/whiteout-entry? entry) (f (aget entry 0) (aget entry 1) (aget entry 2) (aget entry 3))))))
     (defn files
       "Lazy ordered files; with `dir`, only those below it."
       ([drive head] (map entry-map (filter #(not (t/whiteout-entry? %)) (t/entries (:ctx drive) (:root head) ""))))
       ([drive head dir]
        (let [under (str (t/admit-path dir) "/")]
          (map entry-map (filter #(not (t/whiteout-entry? %)) (take-while #(str/starts-with? (aget % 0) under) (t/entries (:ctx drive) (:root head) under)))))))
     (defn read-file
       "Calls `consume` with each part as it verifies. A caller publishing a whole file must wait until this returns."
       [{:keys [ctx]} head path consume]
       (let [entry (or (t/lookup ctx (:root head) (t/admit-path path)) (m/reject :missing-path))
             size (aget entry 1) content (aget entry 4)]
         (when (t/symlink-entry? entry) (m/reject :invalid-symlink-target))
         (when (t/whiteout-entry? entry) (m/reject :whiteout-entry))
         (if (m/u8? content)
           (when (pos? size) (consume content))
           (let [refs (vec (chunk-refs ctx content)) pool (pool-for ctx (count refs)) total (volatile! 0)
                 take! (fn [data]
                         (let [now (vswap! total + (.-length data))]
                           ;; Every chunk but the last is full, and none goes past the recorded size.
                           (when-not (or (= now size) (and (< now size) (= m/max-plaintext-block (.-length data))))
                             (m/reject :file-size))
                           (consume data)))
                 _ (if pool (pool/fetch-chunks pool ctx refs take!) (doseq [ref refs] (take! (o/fetch-chunk ctx ref))))
                 total @total]
             (when-not (= total size) (m/reject :file-size))))))

     (defn- entry-version
       "Changes when anything a reader can see of the file does. A hash, because the entry itself holds keys."
       [entry]
       (.toString (.digest (.update (crypto/createHash "sha256") (o/encode entry))) "hex"))
     (defn- file-item [entry] (assoc (entry-map entry) :version (entry-version entry)))
     (defn after
       "Where `children` goes on after an item. \"0\" is the character after \"/\", so it is past a directory's contents."
       [{:keys [path dir?]}]
       (str (subs path (inc (.lastIndexOf path "/"))) (if dir? "0" "\u0000")))
     (defn- below [ctx root dir]
       (let [under (if (= dir "") "" (str dir "/"))]
         (fn [from] (first (filter #(and (not (t/whiteout-entry? %)) (str/starts-with? (aget % 0) under)) (t/entries ctx root (str under from)))))))
     (defn children
       "Lazy contents of a directory (\"\" is the top): files as {:path :size :mtime :mode :version}, directories as
  {:path :dir? true}. Whatever is inside a directory is skipped, not read. The order is that of the stored paths, where a
  directory's name counts as ending in \"/\". `from` is `after` of an item, to go on past it."
       ([drive head dir] (children drive head dir ""))
       ([{:keys [ctx]} head dir from]
        (when-not (= dir "") (t/admit-path dir))
        (let [next-entry (below ctx (:root head) dir) start (if (= dir "") 0 (inc (.-length dir)))]
          ((fn items [from]
             (lazy-seq
              (when-let [entry (when (:root head) (next-entry from))]
                (let [path (aget entry 0) slash (.indexOf path "/" start)
                      item (if (neg? slash) (file-item entry) {:path (subs path 0 slash) :dir? true})]
                  (cons item (items (after item)))))))
           from))))
     (defn item
       "One file or directory, as in `children`; nil if there is none."
       [{:keys [ctx]} head path]
       (when (:root head)
         (t/admit-path path)
         (if-let [entry (when-not (t/whiteout-entry? (t/lookup ctx (:root head) path)) (t/lookup ctx (:root head) path))]
           (file-item entry)
           (when ((below ctx (:root head) path) "") {:path path :dir? true}))))
     (defn changes
       "What differs at `head` from the older commit `sequence`: {:updated [item ...] :removed [{:path :dir?} ...]}, or nil
  if that commit cannot be reached within `limit` commits. Items are those of `children`."
       [{:keys [ctx] :as drive} head sequence limit]
       (let [base (first (drop-while #(> (:sequence %) sequence) (take limit (take-while some? (iterate #(parent drive %) head)))))]
         (when (or (= 0 sequence) (= sequence (:sequence base)))
           (let [base (when (pos? sequence) base)
                 nodes (fn [commit] (let [seen (volatile! #{})]
                                      (t/walk-nodes ctx (:root commit) #(do (vswap! seen conj (.toString (js/Buffer.from %) "latin1")) true) identity)
                                      @seen))
                 only (fn [commit other] ; entries below the nodes that `other` does not share
                        (let [shared (nodes other) found (volatile! {})]
                          (t/walk-nodes ctx (:root commit) #(not (contains? shared (.toString (js/Buffer.from %) "latin1")))
                                        #(vswap! found assoc (aget % 0) %))
                          @found))
                 old (only base head) new (only head base)
                 updated (filter (fn [[path entry]] (not (some-> (get old path) entry-version (= (entry-version entry))))) new)
                 removed (remove #(contains? new %) (keys old))
                 dirs (fn [paths] (into (sorted-set) (mapcat ancestors-of) paths))
                 dir? (fn [commit path] (some-> (item drive commit path) :dir?))]
             {:updated (into (mapv (fn [path] {:path path :dir? true}) (dirs (map first updated)))
                             (map (comp file-item second)) (sort-by first updated))
              :removed (into (mapv (fn [path] {:path path}) (sort removed))
                             (comp (remove #(dir? head %)) (map (fn [path] {:path path :dir? true})))
                             (reverse (dirs removed)))}))))

     (defn copy-live!
       "Copies the newest `keep` commits, and every object they use, to `target` (a drive with no heads, same secret).
  That leaves out unreferenced objects and merges small packs. The source is not changed. Older commits are not
  reachable in the copy. Returns {:head :objects}."
       [{:keys [ctx] :as source} target keep]
       (when-not (and (pos-int? keep) (not= (:dir source) (:dir target)) (empty? (head-numbers (:dir target))))
         (m/reject :invalid-copy))
       (let [copied (volatile! #{})
             copy! (fn [kind ref] ; true when new
                     (let [k (.toString (js/Buffer.from ref) "latin1")]
                       (when-not (contains? @copied k)
                         (vswap! copied conj k)
                         (when-not (bytes-equal? ref (o/put! (:ctx target) kind (o/fetch ctx kind ref))) (m/reject :copy-mismatch))
                         true)))
             newest (head source)
             commits (take keep (take-while some? (iterate #(parent source %) newest)))]
         (loop [log (:tags newest)]
           (when log
             (copy! "tags" log)
             (recur (:parent (tags/load-entry ctx log)))))
         (doseq [{:keys [ref root]} commits]
           (copy! "commit" ref)
           (t/walk-nodes ctx root #(copy! "node" %)
                         (fn [entry]
                           (let [content (aget entry 4)]
                             (when-not (or (t/symlink-entry? entry) (m/u8? content))
                               (when (= 1 (aget content 0)) (doseq [ref (aget content 1)] (copy! "list" ref)))
                               (doseq [ref (chunk-refs ctx content)] (copy! "chunk" ref)))))))
         (when-let [commit (:commit (:store (:ctx target)))] (commit))
         (when newest (save-head! target newest))
         {:head newest :objects (count @copied)}))))
