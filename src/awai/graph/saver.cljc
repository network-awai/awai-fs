(ns awai.graph.saver
  "Saves one directory to one drive, for a program that stays running (AWAI-4410): POST / with a JSON body, on a Unix
  socket in a directory only its owner can enter.

    {op: save}             -> {sequence, changed}    the whole directory
    {op: save-file, path}  -> {sequence, changed}    one file the caller knows has changed

  The answer is sent once the commit is durable. Anything else is an error, and says nothing about what was stored.
  Files with the size and time they were saved with are not read again."
  (:require [awai.wnfs.model :as m]
            [awai.wnfs.private-tree :as tree]
            [awai.wnfs.batch-store :as batch]
            #?(:cljs ["node:crypto" :as crypto])
            #?(:cljs ["node:os" :as os])
            [awai.graph.drive :as drive]
            [awai.graph.tree :as t]
            #?(:cljs ["node:fs" :as fs])
            #?(:cljs ["node:http" :as http])
            #?(:cljs ["node:net" :as net])
            #?(:cljs ["node:path" :as path])))

#?(:cljs
   (do
     (def ^:private max-body 16384)
     (def ^:private attempts 3)

     ;; Opened only while it is read, and never more than one at a time.
     (defn- lazy-source [file size mtime]
       (let [opened (atom nil)]
         {:size size :mtime mtime :file file
          :read-block (fn [i]
                        (let [source (or @opened (reset! opened (tree/file-source file)))
                              _ (when-not (= size (:size source)) (m/reject :source-changed))
                              data ((:read-block source) i)]
                          (when (= i (dec (js/Math.ceil (/ size m/max-plaintext-block)))) ((:close source)) (reset! opened nil))
                          data))}))
     (defn- source-of [file ^js stat]
       ;; AWAI-4595 M4.5: carry the permission bits through commit!,
       ;; which otherwise defaults every file to mode 420 (0644) and
       ;; strips the execute bit (e.g. tool scripts saved via save-dir
       ;; could no longer be exec'd through a symlink).
       (assoc (lazy-source file (.-size stat) (js/Math.floor (.-mtimeMs stat)))
              :mode (bit-and (.-mode stat) 511)))
     (defn- walk [dir under visit]
       (doseq [entry (fs/readdirSync dir #js {:withFileTypes true})]
         (let [file (str dir "/" (.-name entry)) name (if (= under "") (.-name entry) (str under "/" (.-name entry)))]
           (cond (.isDirectory entry) (walk file name visit) (.isFile entry) (visit name file) (.isSymbolicLink entry) (visit name file)))))
     (defn changed
       "What differs in `dir` from `head`, as `drive/commit!` takes it. (add! source) may replace each source."
       [d head dir add!]
       (let [saved (js/Map.) changes (volatile! (transient {}))]
         (when head (drive/each-file d head (fn [p size mtime] (.set saved p #js [size mtime]))))
         (walk (path/resolve dir) ""
               (fn [name file]
                 (let [stat (fs/lstatSync file) old (.get saved name)]
                   (when old (.delete saved name))
                   (when-not (and old (= (js/Math.floor (.-mtimeMs stat)) (aget old 1)) (= (.-size stat) (aget old 0)))
                     (vswap! changes assoc! name (if (= 40960 (bit-and 61440 (.-mode stat))) {:symlink (fs/readlinkSync file) :mtime (js/Math.floor (.-mtimeMs stat)) :mode 511} (add! (source-of file stat))))))))
         (.forEach saved (fn [_ name] (vswap! changes assoc! name nil)))
         (persistent! @changes)))
     (defn one-file
       "As `changed`, for a single file that must exist."
       [dir name]
       (let [file (path/join dir name) stat (fs/lstatSync file)]
         (when-not (.isFile stat) (m/reject :invalid-source-file))
         {name (source-of file stat)}))

     (defn save!
       "Saves what `request` (a JS object) asks for. If another writer commits first, looks again and retries."
       [d dir ^js request min-sequence]
       (let [op (aget request "op") name (aget request "path")]
         (when-not (or (= op "save") (and (= op "save-file") (string? name))) (m/reject :invalid-request))
         (loop [left attempts]
           (let [head (drive/head d {:min-sequence min-sequence})
                 sealer (drive/sealer d)
                 changes (try
                           (if (= op "save")
                             (let [found (changed d head dir (:add! sealer))] ((:finish! sealer)) found)
                             (one-file dir (t/admit-path name)))
                           (finally ((:close! sealer))))
                 saved (if (empty? changes)
                         (or head {:sequence 0})
                         (try (drive/commit! d head changes (js/Date.now))
                              (catch :default e (if (and (= :head-conflict (:code (ex-data e))) (> left 1)) nil (throw e)))))]
             (if saved {:sequence (:sequence saved) :changed (count changes)} (recur (dec left)))))))

     (defn warm-up!
       "Saves random data to a throwaway store a few times, with the drive's own threads, so that the first real save does
  not run code that has yet to be compiled. Takes about half a second. The drive isn't touched."
       [d]
       (let [scratch (fs/mkdtempSync (path/join (os/tmpdir) "awai-warm-")) source (path/join scratch "source")]
         (try
           (dotimes [i 1000]
             (fs/mkdirSync (str source "/" (mod i 50)) #js {:recursive true})
             (fs/writeFileSync (str source "/" (mod i 50) "/" i) (crypto/randomBytes 4096)))
           (dotimes [i 3]
             (let [dir (path/join scratch (str "drive" i)) _ (fs/mkdirSync dir)
                   store (batch/batch-store (path/join dir "blocks"))]
               (save! (assoc d :dir dir :ctx (assoc (:ctx d) :store store :nodes (atom {}))) source #js {:op "save"} 0)
               ((:close store))))
           (finally (fs/rmSync scratch #js {:recursive true})))))

     (defn start
       "Serves at `socket`. (open) opens the drive; after any failure it is opened again, since a store that failed to
  write stays failed. Calls (ready). Returns the server, to `.close`."
       [open dir socket ready]
       (let [parent (fs/lstatSync (path/dirname socket))]
         (when-not (and (.isDirectory parent) (zero? (bit-and (.-mode parent) 63))) (m/reject :socket-not-private)))
       (let [d (atom (open)) sequence (atom 0)
             reply (fn [^js response status value]
                     (.writeHead response status #js {"content-type" "application/json"})
                     (.end response (js/JSON.stringify (clj->js value))))
             respond (fn [body response]
                       (try
                         (let [request (js/JSON.parse body)]
                           (when-not (object? request) (m/reject :invalid-request))
                           (when-not @d (reset! d (open)))
                           (let [saved (save! @d dir request @sequence)]
                             (reset! sequence (:sequence saved))
                             (reply response 200 saved)))
                         (catch :default e
                           (let [code (or (:code (ex-data e)) (when (instance? js/SyntaxError e) :invalid-request) :failed)
                                 mine? (contains? #{:invalid-request :invalid-path} code)]
                             (when-not mine?
                               (when @d (drive/close! @d) (when-let [close (:close (:store (:ctx @d)))] (try (close) (catch :default _ nil))))
                               (reset! d nil))
                             (reply response (if mine? 400 500) {:error (name code)})))))
             server (http/createServer
                     (fn [^js request ^js response]
                       (if-not (and (= "POST" (.-method request)) (= "/" (.-url request)))
                         (do (.resume request) (reply response 400 {:error "invalid-request"}))
                         (let [parts (volatile! []) size (volatile! 0)]
                           (.on request "data" (fn [^js part]
                                                 (vswap! size + (.-length part))
                                                 (if (> @size max-body) (.destroy request) (vswap! parts conj part))))
                           (.on request "end" #(respond (.toString (js/Buffer.concat (into-array @parts))) response))))))
             listen #(.listen server socket ready)]
         ;; A socket nobody answers was left by a process that was killed.
         (if (fs/existsSync socket)
           (let [probe (net/connect socket)]
             (.on probe "connect" #(do (.destroy probe) (.emit server "error" (js/Error. "already running"))))
             (.on probe "error" (fn [e]
                                  (if (and (= "ECONNREFUSED" (.-code e)) (.isSocket (fs/lstatSync socket)))
                                    (do (fs/unlinkSync socket) (listen))
                                    (.emit server "error" e)))))
           (listen))
         server))))
