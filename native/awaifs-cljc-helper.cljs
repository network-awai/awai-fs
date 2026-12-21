(ns awaifs-cljc-helper
  "AWAI-4595 M4: CLJC awaifs CLI helper (save/save-dir/list/cat/verify/serve).
   Mirrors native/awaifs.kotoba wire formats exactly."
  (:require [awai.graph.drive :as drive]
            [awai.graph.saver :as saver]
            [awai.wnfs.batch-store :as batch]
            [awai.wnfs.private-tree :as tree]
            [clojure.string :as str]
            ["node:fs" :as fs]
            ["node:net" :as net]
            ["node:path" :as path]))

(def args (vec *command-line-args*))
(defn die [msg] (binding [*out* *err*] (println (str "awaifs-cljc: " msg))) (js/process.exit 1))
(defn key-bytes [key-path]
  (let [b (fs/readFileSync key-path)]
    (when-not (= 32 (.-length b)) (die "bad key"))
    (js/Uint8Array.from b)))
(defn open-drive [dir key-path]
  (let [blocks-dir (path/join dir "blocks")]
    (when-not (fs/existsSync blocks-dir) (fs/mkdirSync blocks-dir #js {:recursive true}))
    (let [store (batch/batch-store blocks-dir)]
      {:store store :drive (drive/open-drive store dir (key-bytes key-path))})))
(defn close-drive [{:keys [store drive]}]
  (try (drive/close! drive) (catch :default _ nil))
  (try (when-let [c (:close store)] (c)) (catch :default _ nil)))
(defn read-file-source [file]
  (let [stat (fs/lstatSync file) data (fs/readFileSync file)]
    {:size (.-length data) :mtime (js/Math.floor (.-mtimeMs stat)) :mode (bit-and (.-mode stat) 511)
     :read-block (fn [i] (let [start (* i 65536)] (js/Uint8Array.from (.subarray data start (min (.-length data) (+ start 65536))))))}))
(defn- u8->bytes [u8] (js/Buffer.from u8))
(defn cmd-list [dir key-path]
  (let [{:keys [drive] :as od} (open-drive dir key-path)
        head (drive/head drive)]
    (when head
      (doseq [e (drive/files drive head)]
        (let [kind (cond (:whiteout e) 2 (:symlink e) 1 :else 0)]
          (when (not= 2 kind)
            (if (= 1 kind)
              (println (str (:size e) " " (:mtime e) " " (:mode e) " L " (:path e) " " (:target e)))
              (println (str (:size e) " " (:mtime e) " " (:mode e) " " (:path e))))))))
    (close-drive od)
    0))
(defn cmd-cat [dir key-path p]
  (let [{:keys [drive] :as od} (open-drive dir key-path)
        head (drive/head drive)]
    (when-not head (close-drive od) (die "nothing is saved here"))
    (let [parts (atom [])]
      (try (drive/read-file drive head p #(swap! parts conj (u8->bytes %)))
           (catch :default e (close-drive od) (die (str (:code (ex-data e)) " " (.-message e)))))
      (let [out (js/Buffer.concat (into-array @parts))]
        (.write js/process.stdout out))
      (close-drive od) 0)))
(defn cmd-verify [dir key-path]
  (let [{:keys [drive] :as od} (open-drive dir key-path)
        head (drive/head drive)]
    (if-not head
      (do (close-drive od) 0)
      (do
        (doseq [e (drive/files drive head)]
          (when-not (:symlink e)
            (let [parts (atom [])]
              (try (drive/read-file drive head (:path e) #(swap! parts conj (u8->bytes %)))
                   (catch :default ex (close-drive od) (die (str "verify failed at " (:path e))))))))
        (println (str "commit " (:sequence head) ", " (:files head) " files"))
        (close-drive od) 0))))
(defn parse-ops [ops-bytes]
  (let [s (.toString ops-bytes "utf8") parts (str/split s "\u0000")]
    (loop [i 0 changes (transient {})]
      (if (>= i (count parts)) (persistent! changes)
        (let [tok (nth parts i)]
          (if (= "" tok) (recur (inc i) changes)
            (let [op (subs tok 0 1) p (subs tok 1)]
              (cond
                (= op "A") (let [file (nth parts (inc i)) mtime (nth parts (+ i 2)) mode (nth parts (+ i 3))]
                             (assoc! changes p (assoc (read-file-source file) :mtime (js/parseInt mtime 10) :mode (js/parseInt mode 10)))
                             (recur (+ i 4) changes))
                (= op "L") (let [tgt (nth parts (inc i)) mtime (nth parts (+ i 2))]
                             (assoc! changes p {:symlink tgt :mtime (js/parseInt mtime 10) :mode 511})
                             (recur (+ i 3) changes))
                (= op "W") (do (assoc! changes p {:whiteout true :mtime 0 :mode 0}) (recur (inc i) changes))
                (= op "R") (do (assoc! changes p nil) (recur (inc i) changes))
                :else (die "bad operations")))))))))
(defn cmd-save [dir key-path ops-path time-str]
  (let [{:keys [drive] :as od} (open-drive dir key-path)
        head (drive/head drive)
        changes (parse-ops (fs/readFileSync ops-path))
        saved (drive/commit! drive head changes (js/parseInt time-str 10))]
    (println (str (:sequence saved) " " (apply str (repeat 128 "0"))))
    (close-drive od) 0))
(defn cmd-save-dir [dir key-path src time-str]
  (let [{:keys [drive] :as od} (open-drive dir key-path)
        head (drive/head drive)
        sealer (drive/sealer drive)
        changes (try (let [c (saver/changed drive head src (:add! sealer))] ((:finish! sealer)) c)
                     (finally ((:close! sealer))))]
    (if (empty? changes)
      (do (println "unchanged") (close-drive od) 0)
      (let [saved (drive/commit! drive head changes (js/parseInt time-str 10))]
        (println (str (:sequence saved) " " (apply str (repeat 128 "0"))))
        (close-drive od) 0))))
(def serve-dir (atom nil))
(def serve-key (atom nil))
(defn- serve-list [conn]
  (let [od (open-drive @serve-dir @serve-key)
        head (drive/head (:drive od))]
    (if-not head
      (do (close-drive od) (.write conn "") (.end conn))
      (do
        (doseq [e (drive/files (:drive od) head)]
          (when-not (:whiteout e)
            (if (:symlink e)
              (.write conn (str (:size e) " " (:mtime e) " " (:mode e) " L " (:path e) " " (:target e) "\n"))
              (.write conn (str (:size e) " " (:mtime e) " " (:mode e) " " (:path e) "\n")))))
        (close-drive od)
        (.end conn)))))
(defn- serve-save [conn ops-path time-str]
  (let [od (open-drive @serve-dir @serve-key)
        head (drive/head (:drive od))]
    (try
      (let [changes (parse-ops (fs/readFileSync ops-path))
            saved (drive/commit! (:drive od) head changes (js/parseInt time-str 10))]
        (.write conn (str "OK " (:sequence saved) "\n")))
      (catch :default e
        (.write conn (str "ERR " (.-message e) "\n"))))
    (close-drive od)
    (.end conn)))
(defn- serve-cat [conn p]
  (let [od (open-drive @serve-dir @serve-key)
        head (drive/head (:drive od))]
    (if-not head (do (close-drive od) (.write conn "\u0001") (.end conn))
      (let [parts (atom [])]
        (try (drive/read-file (:drive od) head p #(swap! parts conj (u8->bytes %)))
             (catch :default _ (close-drive od) (.write conn "\u0001") (.end conn) nil))
        (when head (.write conn (js/Buffer.concat (into-array @parts))) (close-drive od) (.end conn))))))
(defn- frame-bytes [payload]
  (let [len (if (nil? payload) -1 (.-length payload))
        hdr (js/Buffer.allocUnsafe 8)]
    (.writeBigInt64LE hdr (js/BigInt len) 0)
    (if (nil? payload) hdr (js/Buffer.concat [hdr payload]))))
(defn cmd-read-session-stdio [dir key-path]
  (let [buf (atom (js/Buffer.alloc 0))]
    (.on js/process.stdin "data"
      (fn [chunk]
        (swap! buf #(js/Buffer.concat [% chunk]))
        (loop []
          (let [idx (.indexOf @buf 0)]
            (when (>= idx 0)
              (let [rel (.subarray @buf 0 idx)
                    rest (.subarray @buf (inc idx))]
                (reset! buf (js/Buffer.from rest))
                (let [od (open-drive dir key-path)
                      head (drive/head (:drive od))]
                  (if-not head
                    (do (close-drive od) (.write js/process.stdout (frame-bytes nil)))
                    (let [parts (atom [])]
                      (try (drive/read-file (:drive od) head (.toString rel "utf8") #(swap! parts conj (u8->bytes %)))
                           (catch :default _ (reset! parts nil)))
                      (close-drive od)
                      (.write js/process.stdout (frame-bytes (when @parts (js/Buffer.concat (into-array @parts))))))))
              (recur))))))
    (js/setInterval (fn [] nil) 3600000)
    0))
(def serve-sock (atom nil))
(defn- serve-read-session-conn [conn]
  (let [buf (atom (js/Buffer.alloc 0))]
    (.on conn "data"
      (fn [chunk]
        (swap! buf #(js/Buffer.concat [% chunk]))
        (loop []
          (let [idx (.indexOf @buf 0)]
            (when (>= idx 0)
              (let [rel (.subarray @buf 0 idx)
                    rest (.subarray @buf (inc idx))]
                (reset! buf (js/Buffer.from rest))
                (let [od (open-drive @serve-dir @serve-key)
                      head (drive/head (:drive od))]
                  (if-not head
                    (do (close-drive od) (.write conn (frame-bytes nil)))
                    (let [parts (atom [])]
                      (try (drive/read-file (:drive od) head (.toString rel "utf8") #(swap! parts conj (u8->bytes %)))
                           (catch :default _ (reset! parts nil)))
                      (close-drive od)
                      (.write conn (frame-bytes (when @parts (js/Buffer.concat (into-array @parts))))))))
              (recur))))))))))
(defn- handle-serve-conn [conn]
  (let [chunks (atom [])
        decided (atom false)]
    (.on conn "data"
      (fn [chunk]
        (swap! chunks conj chunk)
        (when-not @decided
          (let [raw (js/Buffer.concat (into-array @chunks))
                text (.toString raw "utf8")]
            (when (.includes text "\u0000")
              (let [words (vec (remove empty? (str/split text "\u0000")))
                    cmd (first words)]
                (when (= cmd "read-session")
                  (reset! decided true)
                  (serve-read-session-conn conn)
                  ;; Replay any bytes already received past the command word
                  ;; (paths may have arrived in the same chunk).
                  (let [idx (.indexOf raw 0)]
                    (when (>= idx 0)
                      (let [rest (.subarray raw (inc idx))]
                        (when (pos? (.-length rest))
                          (.emit conn "data" (js/Buffer.from rest))))))))))))
    (.on conn "end"
      #(when-not @decided
         (let [raw (js/Buffer.concat (into-array @chunks))
               text (.toString raw "utf8")
               words (vec (remove empty? (str/split text "\u0000")))
               cmd (first words)]
           (cond
             (= cmd "stop") (do (try (fs/unlinkSync @serve-sock) (catch :default _ nil)) (.end conn) (js/process.exit 0))
             (= cmd "list") (serve-list conn)
             (= cmd "cat") (if (second words) (serve-cat conn (second words)) (do (.write conn "") (.end conn)))
             (= cmd "save") (serve-save conn (second words) (nth words 2))
             (= cmd "find") (do (.write conn "") (.end conn))
             :else (do (.write conn "") (.end conn)))))))))
(defn cmd-serve [dir key-path sock]
  (reset! serve-dir dir) (reset! serve-key key-path) (reset! serve-sock sock)
  (let [od (open-drive dir key-path)
        head (drive/head (:drive od))]
    (when-not head (close-drive od) (die "nothing is saved here"))
    (close-drive od))
  (try (fs/unlinkSync sock) (catch :default _ nil))
  (let [server (net/createServer handle-serve-conn)]
    (.on server "error" #(die (str "serve: " (.-message %))))
    (.listen server sock #(println "ready"))
    ;; Stay alive until the socket is removed or stop arrives.
    (js/setInterval (fn [] nil) 3600000)
    0))
(defn main []
  (let [op (first args) a (vec (rest args))]
    (cond
      (= op "list") (js/process.exit (cmd-list (nth a 0) (nth a 1)))
      (= op "cat") (js/process.exit (cmd-cat (nth a 0) (nth a 1) (nth a 2)))
      (= op "verify") (js/process.exit (cmd-verify (nth a 0) (nth a 1)))
      (= op "save") (js/process.exit (cmd-save (nth a 0) (nth a 1) (nth a 2) (nth a 3)))
      (= op "save-dir") (js/process.exit (cmd-save-dir (nth a 0) (nth a 1) (nth a 2) (nth a 3)))
      (= op "serve") (cmd-serve (nth a 0) (nth a 1) (nth a 2))
      (= op "read-session-stdio") (cmd-read-session-stdio (nth a 0) (nth a 1))
      :else (die (str "unknown op: " op)))))
(main)
