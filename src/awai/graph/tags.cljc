(ns awai.graph.tags
  "Tags on paths. The saved truth is an append-only encrypted log, named by each commit; a SQLite index made from it
  answers searches and can be thrown away at any time. See docs/awai-graph-v1.md."
  (:require [clojure.string :as str]
            [awai.wnfs.model :as m]
            [awai.graph.object :as o]
            [awai.graph.tree :as t]
            #?(:cljs ["node:sqlite" :refer [DatabaseSync]])))

#?(:cljs
   (do
     (def ^:private max-log-bytes 200000)

     (defn admit-tag
       "The tag as stored: NFC, so that equal-looking tags are equal."
       [tag]
       (when-not (and (string? tag) (.isWellFormed tag)) (m/reject :invalid-tag))
       (let [tag (.normalize tag "NFC")]
         (when-not (and (<= 1 (.-length tag) 128) (not (re-find #"[\u0000-\u001f\u007f]" tag))) (m/reject :invalid-tag))
         tag))

     ;; An operation is [path tag add?]; a nil tag removes every tag of the path.
     (defn- batches [ops]
       (loop [ops ops batch [] size 0 done []]
         (if-let [[path tag :as op] (first ops)]
           (let [n (+ 16 (js/Buffer.byteLength path) (if tag (js/Buffer.byteLength tag) 0))]
             (if (and (seq batch) (> (+ size n) max-log-bytes))
               (recur ops [] 0 (conj done batch))
               (recur (next ops) (conj batch op) (+ size n) done)))
           (cond-> done (seq batch) (conj batch)))))
     (defn append!
       "Adds operations after log entry `log` (nil for none). Returns the new last entry's ref."
       [ctx log ops]
       (reduce (fn [log batch]
                 (o/put! ctx "tags" (o/encode #js [(or log nil)
                                                   (into-array (map (fn [[path tag add?]] #js [path (or tag nil) (if add? 1 0)]) batch))])))
               log (batches ops)))

     (defn load-entry [ctx ref]
       (let [value (o/decode (o/fetch ctx "tags" ref))]
         (when-not (and (array? value) (= 2 (.-length value)) (array? (aget value 1)) (pos? (.-length (aget value 1))))
           (m/reject :invalid-tag-log))
         (let [[parent ops] value]
           (when parent (o/admit-ref parent))
           (doseq [op ops]
             (when-not (and (array? op) (= 3 (.-length op)) (contains? #{0 1} (aget op 2))
                            (or (some? (aget op 1)) (zero? (aget op 2))))
               (m/reject :invalid-tag-log))
             (t/admit-path (aget op 0))
             (when (some? (aget op 1))
               (when-not (= (aget op 1) (admit-tag (aget op 1))) (m/reject :invalid-tag-log))))
           {:ref ref :parent parent :ops ops})))

     (defn open-index
       "A search index in memory, or in `file`. It holds paths and tags unencrypted: keep it on the owner's own machine.
  A file that isn't this index, or is damaged, is refused; delete it and the next sync rebuilds it."
       ([] (open-index ":memory:"))
       ([file]
        (try
          (let [db (DatabaseSync. file)
                found (.-user_version (.get (.prepare db "PRAGMA user_version")))]
            (try
              (case found
                0 (do (when (pos? (.-n (.get (.prepare db "SELECT count(*) AS n FROM sqlite_schema")))) (m/reject :invalid-index))
                      (.exec db "PRAGMA journal_mode = WAL; BEGIN;
                                 CREATE TABLE tags (tag TEXT NOT NULL, path TEXT NOT NULL, PRIMARY KEY (tag, path)) STRICT, WITHOUT ROWID;
                                 CREATE INDEX by_path ON tags (path);
                                 CREATE TABLE state (id INTEGER PRIMARY KEY CHECK (id = 0), log TEXT NOT NULL) STRICT;
                                 INSERT INTO state VALUES (0, ''); PRAGMA user_version = 1; COMMIT;"))
                1 (when-not (= "ok" (.-quick_check (.get (.prepare db "PRAGMA quick_check(1)")))) (m/reject :invalid-index))
                (m/reject :invalid-index))
              {:db db}
              (catch :default e (.close db) (throw e))))
          (catch :default e (if (ex-data e) (throw e) (m/reject :invalid-index))))))
     (defn close-index! [{:keys [^js db]}] (.close db))

     (defn sync-index!
       "Brings the index to the log entry `log` (nil for none): only what is new, or everything if the index is on another
  history. All or nothing."
       [{:keys [^js db]} ctx log]
       (let [hex #(if % (.toString (js/Buffer.from %) "hex") "")
             at (.-log (.get (.prepare db "SELECT log FROM state")))
             ;; Newest first. Keeping refs only, so a long history does not stay in memory.
             [refs known?] (loop [ref log refs ()]
                             (cond (= at (hex ref)) [refs true]
                                   (nil? ref) [refs false]
                                   :else (recur (:parent (load-entry ctx ref)) (conj refs ref))))]
         (when-not (and known? (empty? refs))
           (.exec db "BEGIN IMMEDIATE")
           (try
             (when-not known? (.exec db "DELETE FROM tags"))
             (let [add (.prepare db "INSERT OR IGNORE INTO tags VALUES (?, ?)")
                   drop (.prepare db "DELETE FROM tags WHERE tag = ? AND path = ?")
                   clear (.prepare db "DELETE FROM tags WHERE path = ?")]
               (doseq [ref refs, op (:ops (load-entry ctx ref))]
                 (let [path (aget op 0) tag (aget op 1)]
                   (cond (nil? tag) (.run clear path)
                         (= 1 (aget op 2)) (.run add tag path)
                         :else (.run drop tag path)))))
             (.run (.prepare db "UPDATE state SET log = ?") (hex log))
             (.exec db "COMMIT")
             (catch :default e (.exec db "ROLLBACK") (throw e))))
         nil))

     (defn search
       "Paths that have every tag in `all` and none in `none`, in order; below `dir`, after `after`, at most `limit`."
       [{:keys [^js db]} {:keys [all none dir after limit] :or {limit 100}}]
       (when-not (and (seq all) (<= (+ (count all) (count none)) 32) (pos-int? limit) (<= limit 10000)) (m/reject :invalid-search))
       (let [all (distinct (map admit-tag all)) none (map admit-tag none)
             ;; Start from the tag with the fewest paths.
             size (.prepare db "SELECT count(*) AS n FROM tags WHERE tag = ?")
             [start & others] (if (next all) (sort-by #(.-n (.get size %)) all) all)
             has "EXISTS (SELECT 1 FROM tags x WHERE x.tag = ? AND x.path = t.path)"
             parts (concat [["t.tag = ?" start]]
                           (map (fn [tag] [has tag]) others)
                           (map (fn [tag] [(str "NOT " has) tag]) none)
                           (when dir (t/admit-path dir) [["t.path >= ?" (str dir "/")] ["t.path < ?" (str dir "0")]])
                           (when after [["t.path > ?" (t/admit-path after)]]))
             statement (.prepare db (str "SELECT t.path AS path FROM tags t WHERE " (str/join " AND " (map first parts)) " ORDER BY t.path LIMIT ?"))
             rows (.apply (.-all statement) statement (into-array (concat (map second parts) [limit])))]
         (mapv #(.-path %) rows)))
     (defn tags-of [{:keys [^js db]} path]
       (mapv #(.-tag %) (.all (.prepare db "SELECT tag FROM tags WHERE path = ? ORDER BY tag") (t/admit-path path))))
     (defn all-tags [{:keys [^js db]}]
       (mapv (fn [row] [(.-tag row) (.-n row)]) (.all (.prepare db "SELECT tag, count(*) AS n FROM tags GROUP BY tag ORDER BY tag"))))))
