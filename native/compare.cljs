(ns compare
  "AWAI-4403: the native program against the .cljc implementation, on the same synthetic data.
    nbb -cp src native/compare.cljs <program> <empty directory>
  Without compression both must make exactly the same commit: its ref covers every byte below it. With compression the
  bytes may differ, so each must read what the other wrote."
  (:require [awai.graph.drive :as drive] [awai.graph.tags :as tags] [awai.wnfs.batch-store :as batch] [awai.wnfs.private-tree :as tree]
            [clojure.string :as str]
            ["node:child_process" :as cp] ["node:crypto" :as crypto] ["node:fs" :as fs] ["node:path" :as path] ["node:zlib" :as zlib]))

(def args (vec *command-line-args*))
(def program (path/resolve (first args)))
(def work (path/resolve (second args)))
(def counts (atom {:ok 0 :bad 0}))
(defn check [name ok?]
  (swap! counts update (if ok? :ok :bad) inc)
  (when-not ok? (println "FAILED:" name)))
(defn file [& parts] (apply path/join work parts))
(def key-bytes (.digest (.update (crypto/createHash "sha256") "synthetic key")))
(defn native-env [threads & xs]
  (cp/spawnSync program (into-array (map str xs)) #js {:maxBuffer 2e9 :env (js/Object.assign #js {} js/process.env #js {:AWAI_THREADS (str threads)})}))
(defn native [& xs] (apply native-env 6 xs))
(defn text [^js r] (.toString (.-stdout r)))
(defn refused? [^js r why] (and (not= 0 (.-status r)) (or (.-status r) (.-signal r)) (or (nil? why) (str/includes? (.toString (.-stderr r)) why))))

;; The same bytes every time.
(defn stream [seed n]
  (let [c (crypto/createCipheriv "aes-128-ctr" (.subarray (.digest (.update (crypto/createHash "sha256") (str seed))) 0 16) (js/Buffer.alloc 16))]
    (.update c (js/Buffer.alloc n))))
(defn words [seed n] ; compressible
  (let [r (stream seed (* 2 n)) dict (mapv #(str (.toString (.subarray r (* 8 %) (+ 5 (mod % 7) (* 8 %))) "base64") " ") (range 400))]
    (loop [out [] size 0 i 0]
      (if (>= size n) (.subarray (js/Buffer.from (str/join out)) 0 n)
        (let [w (nth dict (mod (+ (aget r i) (* 256 (aget r (inc i)))) (if (even? (quot i 4000)) 400 40)))]
          (recur (conj out w) (+ size (count w)) (mod (+ i 2) (dec (* 2 n)))))))))

(defn open-cljc [dir]
  (let [blocks (batch/batch-store (path/join dir "blocks"))]
    {:blocks blocks :drive (drive/open-drive blocks dir (js/Uint8Array.from key-bytes))}))
(defn with-cljc [dir f]
  (fs/mkdirSync dir #js {:recursive true})
  (let [{:keys [blocks drive]} (open-cljc dir)]
    (try (f drive) (finally (drive/close! drive) ((:close blocks))))))
(defn read-cljc [drive head name]
  (let [parts (atom [])] (drive/read-file drive head name #(swap! parts conj (js/Buffer.from %))) (js/Buffer.concat (into-array @parts))))

;; A step is {:add {path bytes} :remove [path] :tags [[path tag add?]]}.
(def step (atom 0))
(defn save-both! [a b {:keys [add remove tags]} threads]
  (let [n (swap! step inc) time (+ 1765400000000 n)
        dir (file (str "src" n)) _ (fs/mkdirSync dir)
        sources (into {} (map-indexed (fn [i [p data]] (let [f (path/join dir (str i))] (fs/writeFileSync f data) [p f])) add))
        meta (fn [p] {:mtime (* 1000 (count p)) :mode (if (even? (count p)) 420 493)})
        ;; Removals are written to the tag log in the order of the caller's changes, so both get them in the order of this map.
        changes (merge (into {} (map (fn [[p f]] [p (merge (tree/file-source f) (meta p))])) sources) (into {} (map (fn [p] [p nil])) remove))
        remove (keep (fn [[p source]] (when-not source p)) changes)
        ops (str (apply str (map (fn [[p f]] (str "A" p "\u0000" f "\u0000" (:mtime (meta p)) "\u0000" (:mode (meta p)) "\u0000")) sources))
                 (apply str (map #(str "R" % "\u0000") remove))
                 (apply str (map (fn [[p t add?]] (str (if add? "T" "U") p "\u0000" t "\u0000")) tags)))
        _ (fs/writeFileSync (file "ops") ops)
        r (native-env threads "save" b (file "key") (file "ops") time)
        head (with-cljc a (fn [d]
                            (drive/commit! d (drive/head d) changes time {:tags tags})))]
    (fs/rmSync dir #js {:recursive true})
    {:native r :head head :same? (= (text r) (str (:sequence head) " " (.toString (js/Buffer.from (:ref head)) "hex") "\n"))}))
(defn cids [dir]
  (let [d (path/join dir "blocks") found (atom #{})]
    (doseq [f (fs/readdirSync d)]
      (let [b (fs/readFileSync (path/join d f))]
        (loop [at 18] (when (< at (.-length b))
                        (let [[n w] (loop [i 0 v 0] (let [x (aget b (+ at i)) v (+ v (* (bit-and x 127) (js/Math.pow 128 i)))] (if (< x 128) [v (inc i)] (recur (inc i) v))))]
                          (swap! found conj (.toString b "hex" (+ at w) (+ at w 36)))
                          (recur (+ at w n)))))))
    @found))
(defn check-reading [name dir expected]
  (with-cljc dir
    (fn [d]
      (let [head (drive/head d)]
        (check (str name ": .cljc lists it") (= (sort (map :path (drive/files d head))) (sort (keys expected))))
        (doseq [[p data] expected] (check (str name ": .cljc reads " p) (.equals data (read-cljc d head p))))
        (let [listed (text (native "list" dir (file "key")))]
          (check (str name ": native lists it") (= listed (apply str (map (fn [f] (str (:size f) " " (:mtime f) " " (:mode f) " " (:path f) "\n")) (drive/files d head)))))))))
  (doseq [[p data] (take 40 expected)] (check (str name ": native reads " p) (.equals data (.-stdout (native "cat" dir (file "key") p)))))
  (let [out (file (str "out" (swap! step inc)))]
    (check (str name ": native restores") (= 0 (.-status (native "restore" dir (file "key") out))))
    (doseq [[p data] expected] (check (str name ": restored " p) (.equals data (fs/readFileSync (path/join out p)))))
    (fs/rmSync out #js {:recursive true})))

(fs/mkdirSync work #js {:recursive true})
(when (seq (fs/readdirSync work)) (throw (js/Error. "not an empty directory")))
(fs/writeFileSync (file "key") key-bytes)

;; ---- 1. the same commits
(def sizes [0 1 511 512 513 4096 70000 262103 262104 262105 524208 (* 8 262104) (inc (* 8 262104)) 5000000 25000000])
(def odd-names ["é/日本語.txt" "😀/smile" "￮/after" "" "a.b/c" "a/b" "a b" "a-b" ".hidden" "..." "x/.../y"])
(let [a (file "same-cljc") b (file "same-native")
      start (merge (into {} (map (fn [n] [(str "size/" n) (stream n n)])) sizes)
                   (into {} (map (fn [n] [n (stream n 700)])) odd-names)
                   (into {} (map (fn [i] [(str "d" (mod i 37) "/e" (mod i 5) "/f" i) (stream (str "s" i) (+ 1 (mod (* i 977) 9000)))])) (range 3000)))
      expected (atom start)
      go (fn [name step threads]
           (let [{:keys [native same?]} (save-both! a b step threads)]
             (check (str "same commit: " name " " (.toString (.-stderr native))) same?)
             (swap! expected #(apply dissoc (merge % (:add step)) (:remove step)))))]
  (go "first" {:add start} 6)
  (go "one change" {:add {"d3/e1/f151" (stream "x" 4096)}} 6)
  (go "new file, removal" {:add {"d3/new" (stream "y" 100000)} :remove ["size/513"]} 1)
  (go "directory becomes file" {:add {"size" (stream "z" 10)} :remove (map #(str "size/" %) (remove #{513} sizes))} 0)
  (go "tags" {:add {} :tags [["d3/new" "red" true] ["d3/new" "é" true] ["size" "red" true] ["a/b" "red" true] ["a/b" "red" false] ["a/b" "blue" true]]} 1)
  (go "removing a tagged file" {:add {} :remove ["d3/new"]} 1)
  (go "many tags" {:add {} :tags (vec (for [i (range 3000)] [(str "d" (mod i 37) "/e" (mod i 5) "/f" i) (str "tag" (mod i 9)) true]))} 1)
  (go "many changes" {:add (into {} (map (fn [i] [(str "d" (mod i 37) "/e" (mod i 5) "/f" i) (stream (str "t" i) 600)])) (range 0 3000 3))} 4)
  (check "the same objects" (= (cids a) (cids b)))
  (doseq [i (range 1 60)]
    (go (str "random edit " i)
        {:add (into {} (map (fn [k] [(str "r" (mod (* i k) 13) "/" (mod (* 7 i k) 101)) (stream (str i "." k) (+ 1 (mod (* i k 31) 1500)))])) (range 1 (+ 2 (mod i 9))))
         :remove (take (mod i 5) (filter #(and (str/starts-with? % "d") (= 0 (mod (hash %) 7)) ) (sort (keys @expected))))} (mod i 3)))
  (check "the same objects, later" (= (cids a) (cids b)))
  (check-reading "native's drive" b @expected)
  (check-reading ".cljc's drive" a @expected)
  (with-cljc a
    (fn [d]
      (let [idx (tags/open-index)]
        (tags/sync-index! idx (:ctx d) (:tags (drive/head d)))
        (doseq [q [{:all ["red"]} {:all ["tag1"]} {:all ["tag1"] :dir "d3"} {:all ["tag2"] :after "d2/e1" :limit 7} {:all ["é"]} {:all ["blue"] :none ["red"]}
                   {:all ["tag3" "tag4"]} {:all ["tag3"] :none ["tag4"] :limit 10000} {:all ["nothing"]}]]
          (check (str "the same search " q)
                 (= (apply str (map #(str % "\n") (tags/search idx q)))
                    (text (apply native "search" b (file "key") (or (:limit q) 100) (or (:dir q) "") (or (:after q) "") (concat (:all q) ["--"] (:none q)))))))
        (tags/close-index! idx)))))

;; ---- 2. compressed
(let [a (file "packed-cljc") b (file "packed-native")
      data (merge (into {} (map (fn [n] [(str "size" n) (words n n)])) [600 3000 4096 60000 262104 262105 3000000])
                  {"zeros" (js/Buffer.alloc 1000000) "mixed" (js/Buffer.concat #js [(stream 1 90000) (words 2 90000) (stream 3 200000) (words 4 400000)])}
                  (into {} (map (fn [i] [(str "many/" i) (words i (+ 520 (* 13 i)))])) (range 150)))]
  (doseq [threads [6 0]]
    (fs/rmSync a #js {:recursive true :force true}) (fs/rmSync b #js {:recursive true :force true})
    (save-both! a b {:add data} threads)
    (check-reading "native's packed drive" b data)
    (check-reading ".cljc's packed drive" a data))
  (let [size (fn [dir] (reduce + (map #(.-size (fs/statSync (path/join dir "blocks" %))) (fs/readdirSync (path/join dir "blocks")))))]
    (println (str "compressed: " (reduce + (map #(.-length %) (vals data))) " bytes; .cljc stores " (size a) ", native " (size b)))))

;; ---- 3. refusals
(let [good (file "good") big (stream "big" 3000000)
      ops! (fn [s] (fs/writeFileSync (file "ops") s) (file "ops"))
      _ (fs/writeFileSync (file "f") (stream "f" 5000)) _ (fs/writeFileSync (file "big") big)
      add (fn [p f] (str "A" p "\u0000" f "\u00000\u0000420\u0000"))
      save (fn [dir s] (native "save" dir (file "key") (ops! s) 5))
      _ (check "save" (= 0 (.-status (save good (str (add "dir/f" (file "f")) (add "big" (file "big")))))))
      copy (fn [] (let [d (file (str "copy" (swap! step inc)))] (fs/cpSync good d #js {:recursive true}) d))
      pack "blocks/pack-00000001.car"
      refuse (fn [name why s] (let [d (copy) before (count (fs/readdirSync d))]
                                (check (str "refuses " name) (refused? (save d s) why))
                                (check (str "refuses " name ": nothing saved") (= before (count (fs/readdirSync d))))
                                (fs/rmSync d #js {:recursive true})))
      f (file "f")]
  (doseq [p ["" "/a" "a/" "a//b" "." ".." "a/./b" "a/../b" "a/.." (apply str (repeat 1025 "x"))]] (refuse (str "the path " (subs p 0 (min 9 (count p)))) "invalid-path" (add p f)))
  (fs/writeFileSync (file "badutf") (js/Buffer.concat #js [(js/Buffer.from "A") (js/Buffer.from #js [0xc3 0x28]) (js/Buffer.from (str "\u0000" f "\u00000\u00000\u0000"))]))
  (check "refuses bad UTF-8" (refused? (native "save" good (file "key") (file "badutf") 1) "invalid-path"))
  (refuse "a file below a file" "path-conflict" (add "big/x" f))
  (refuse "a file over a directory" "path-conflict" (add "dir" f))
  (refuse "both at once" "path-conflict" (str (add "q" f) (add "q/r" f)))
  (refuse "the same path twice" "invalid-changes" (str (add "q" f) (add "q" f)))
  (refuse "removing what is not there" "missing-path" "Rnope\u0000")
  (refuse "a tag on what is not there" "missing-path" "Tnope\u0000x\u0000")
  (refuse "a bad tag" "invalid-tag" "Tbig\u0000a\nb\u0000")
  (refuse "a long tag" "invalid-tag" (str "Tbig\u0000" (apply str (repeat 129 "x")) "\u0000"))
  (refuse "a missing source" nil (add "q" (file "missing")))
  (fs/symlinkSync f (file "link")) (refuse "a link as a source" nil (add "q" (file "link")))
  (refuse "a directory as a source" nil (add "q" work))
  (fs/writeFileSync (file "key2") (crypto/randomBytes 32)) (check "refuses the wrong key" (refused? (native "list" good (file "key2")) "authentication failed"))
  (fs/writeFileSync (file "key3") (crypto/randomBytes 31)) (check "refuses a short key" (refused? (native "list" good (file "key3")) "bad key"))
  (let [size (.-size (fs/statSync (path/join good pack)))]
    (doseq [at (concat [0 5 17 18 19 20 21 22 23 60 100] (map #(js/Math.floor (* size (/ % 40))) (range 1 40)) [(dec size)])]
      (let [d (copy) fd (fs/openSync (path/join d pack) "r+") b (js/Buffer.alloc 1)]
        (fs/readSync fd b 0 1 at) (aset b 0 (bit-xor (aget b 0) 1)) (fs/writeSync fd b 0 1 at) (fs/closeSync fd)
        (let [out (file (str "o" (swap! step inc))) rs [(native "restore" d (file "key") out) (native "list" d (file "key"))]]
          ;; Every byte of this pack belongs to something a restore reads.
          (check (str "refuses a changed byte at " at) (refused? (first rs) nil))
          (check (str "never shows a changed byte at " at)
                 (every? (fn [[p data]] (or (not (fs/existsSync (path/join out p))) (let [got (fs/readFileSync (path/join out p))] (.equals got (.subarray data 0 (.-length got))))))
                         {"dir/f" (stream "f" 5000) "big" big}))
          (fs/rmSync out #js {:recursive true :force true}))
        (fs/rmSync d #js {:recursive true})))
    (doseq [keep [0 10 18 500 (dec size)]]
      (let [d (copy)] (fs/truncateSync (path/join d pack) keep) (check (str "refuses a pack cut to " keep) (refused? (native "restore" d (file "key") (path/join d "out")) nil)) (fs/rmSync d #js {:recursive true}))))
  (let [d (copy)] (fs/unlinkSync (path/join d pack)) (check "refuses a missing pack" (refused? (native "list" d (file "key")) nil)) (fs/rmSync d #js {:recursive true}))
  (let [d (copy)] (save d (add "two" f)) (fs/unlinkSync (path/join d pack)) (check "refuses a gap in the packs" (refused? (native "list" d (file "key")) "missing-pack")) (fs/rmSync d #js {:recursive true}))
  (doseq [at (range 0 92 7)]
    (let [d (copy) h (path/join d "head-00000001") b (fs/readFileSync h)] (aset b at (bit-xor (aget b at) 1)) (fs/writeFileSync h b)
      (check (str "refuses a changed head at " at) (refused? (native "list" d (file "key")) "authentication failed")) (fs/rmSync d #js {:recursive true})))
  (let [d (copy)] (fs/renameSync (path/join d "head-00000001") (path/join d "head-00000002")) (check "refuses a renamed head" (refused? (native "list" d (file "key")) "authentication failed")) (fs/rmSync d #js {:recursive true}))
  (let [out (file "once")] (native "restore" good (file "key") out) (check "a restore never adds to a directory that exists" (refused? (native "restore" good (file "key") out) "cannot create the directory"))))

;; ---- 4. Zstandard, against Node's
(let [z zlib
      inputs (concat (map (fn [n] (stream (str "z" n) n)) [1 5 100 5000 262104])
                     (map (fn [n] (words (str "w" n) n)) [1 63 64 65 500 1023 1024 1025 9000 16383 16384 131071 131072 131073 262104])
                     [(js/Buffer.alloc 262104) (js/Buffer.alloc 1) (fs/readFileSync "src/awai/graph/drive.cljc") (.subarray (fs/readFileSync program) 0 262104)]
                     (for [k (range 40)] ; copies of itself at random distances, and random bytes of a few kinds
                       (let [r (stream (str "g" k) 600000) n (+ 1 (mod (.readUInt32LE r 0) 262104)) kinds (+ 1 (mod (aget r 4) 250)) b (js/Buffer.alloc n)]
                         (loop [i 0 at 8]
                           (if (>= i n) b
                             (let [copy? (and (> i 20) (not= 0 (mod (aget r at) 3))) back (+ 1 (mod (.readUInt32LE r (+ at 1)) i)) len (min (- n i) (+ 1 (mod (.readUInt16LE r (+ at 5)) 400)))]
                               (dotimes [j len] (aset b (+ i j) (if copy? (aget b (- (+ i j) back)) (mod (aget r (+ at 7 (mod j 60))) kinds))))
                               (recur (+ i len) (+ 8 (mod (+ at 70) 590000)))))))))]
  (doseq [[i data] (map-indexed vector inputs)]
    (fs/writeFileSync (file "z") data)
    (let [^js r (native "zstd-test" (file "z") "c")]
      (check (str "Node opens native's Zstandard " i) (try (.equals data (.zstdDecompressSync z (.-stdout r))) (catch :default _ false))))
    (doseq [level [-5 1 3 9 19]]
      (fs/writeFileSync (file "z") (.zstdCompressSync z data #js {:params (js/Object.fromEntries #js [#js [(.. z -constants -ZSTD_c_compressionLevel) level]])}))
      (check (str "native opens Node's Zstandard " i " " level) (.equals data (.-stdout (native "zstd-test" (file "z") "d")))))))

;; ---- 5. stopping, competing and failing. A saved commit must be whole; an answer must mean it was saved.
(defn whole? [dir] ; every file of the newest commit reads, in both
  (let [out (file (str "w" (swap! step inc))) ^js r (native "restore" dir (file "key") out)]
    (fs/rmSync out #js {:recursive true :force true})
    (and (= 0 (.-status r)) (with-cljc dir (fn [d] (let [head (drive/head d)] (doseq [f (drive/files d head)] (read-cljc d head (:path f))) true))))))
(defn sequence-of [dir] (with-cljc dir (fn [d] (or (:sequence (drive/head d)) 0))))
(let [dir (file "kill") src (file "kill-src")]
  (fs/mkdirSync src)
  (dotimes [i 400] (fs/writeFileSync (path/join src (str "f" i)) (stream (str "k" i) 6000)))
  (native "save-dir" dir (file "key") src 1)
  (dotimes [n 60]
    (dotimes [i 400] (fs/writeFileSync (path/join src (str "f" i)) (stream (str "k" n "." i) (+ 600 (mod (* i n) 20000)))))
    (let [before (sequence-of dir)
          ^js r (cp/spawnSync program #js ["save-dir" dir (file "key") src (str (+ 2 n))] #js {:timeout (+ 1 (mod (* n 7) 60)) :killSignal "SIGKILL"})
          after (sequence-of dir)]
      (check (str "kill " n ": old or new") (contains? #{before (inc before)} after))
      (check (str "kill " n ": an answer means saved") (or (= "" (text r)) (= after (inc before))))
      (when (= 0 (mod n 6)) (check (str "kill " n ": whole") (whole? dir)))))
  (check "after the kills, a save works" (= 0 (.-status (native "save-dir" dir (file "key") src 99))))
  (check "after the kills: whole" (whole? dir)))
(let [dir (file "race")]
  (fs/writeFileSync (file "f") (stream "f" 5000))
  (dotimes [n 15]
    (let [before (sequence-of dir)
          script (apply str (map (fn [k] (fs/writeFileSync (file (str "race-ops" k)) (str "Ar" n "-" k "\u0000" (file "f") "\u00000\u0000420\u0000"))
                                         (str "'" program "' save '" dir "' '" (file "key") "' '" (file (str "race-ops" k)) "' 1 > '" (file (str "race-out" k)) "' 2>/dev/null &\n")) (range 6)))
          _ (cp/spawnSync "sh" #js ["-c" (str script "wait")])
          answers (filter #(not= "" %) (map #(.toString (fs/readFileSync (file (str "race-out" %)))) (range 6)))
          after (sequence-of dir)]
      (check (str "race " n ": as many answers as commits") (= (- after before) (count answers)))
      (check (str "race " n ": no two answers for one number") (apply distinct? (or (seq (map #(first (str/split % #" ")) answers)) [0])))
      (check (str "race " n ": at least one") (pos? (count answers)))))
  (check "after the races: whole" (whole? dir)))
(let [dir (file "full") big (file "full-src")]
  (fs/writeFileSync big (stream "full" 20000000)) (fs/writeFileSync (file "ops") (str "Abig\u0000" big "\u00000\u0000420\u0000"))
  (native "save-dir" dir (file "key") (file "kill-src") 1)
  (let [before (sequence-of dir)
        ^js r (cp/spawnSync "sh" #js ["-c" (str "trap '' XFSZ; ulimit -f 8000; '" program "' save '" dir "' '" (file "key") "' '" (file "ops") "' 2")])]
    (check "a write that fails is not reported as saved" (and (not= 0 (.-status r)) (= "" (text r)) (= before (sequence-of dir))))
    (check "after a failed write: whole" (whole? dir)))
  ;; A worker that dies must end the save.
  (let [_ (fs/writeFileSync big (js/Buffer.alloc 200000000 (words "full" 1000000))) before (sequence-of dir)
        ^js r (cp/spawnSync "sh" #js ["-c" (str "'" program "' save '" dir "' '" (file "key") "' '" (file "ops") "' 2 & p=$!; k=; n=0; while [ -z \"$k\" ] && [ $n -lt 20 ]; do k=$(pgrep -P $p | head -1); n=$((n+1)); done; [ -n \"$k\" ] && kill -9 $k && echo killed >&2; wait $p")])
        killed? (str/includes? (.toString (.-stderr r)) "killed") after (sequence-of dir)]
    (check "a worker's death never leaves half" (if (= "" (text r)) (= before after) (= (inc before) after)))
    (println (str "worker killed: " killed? ", saved: " (> after before)))
    (check "after it: whole" (whole? dir))))
(let [dir (file "grow") src (file "growing")]
  (fs/writeFileSync src (stream "a" 3000000)) (fs/writeFileSync (file "ops") (str "Ax\u0000" src "\u00000\u0000420\u0000Ay\u0000" src "\u00000\u0000420\u0000"))
  (native "save" dir (file "key") (file "ops") 1)
  (fs/truncateSync (file "key") 32)
  (check "two names for one file" (whole? dir)))

;; ---- 6. what the security review found (2026-12-11)
(defn fresh [name files] ; a source directory
  (let [src (file name)]
    (doseq [[p data] files] (fs/mkdirSync (path/dirname (path/join src p)) #js {:recursive true}) (fs/writeFileSync (path/join src p) data))
    src))
(defn save-dir [dir src & more] (apply native "save-dir" dir (file "key") src 1 more))
(defn restored [dir] (let [out (file (str "r" (swap! step inc))) ^js r (native "restore" dir (file "key") out)] [r out]))
(defn copy-of [dir] (let [d (file (str "copy" (swap! step inc)))] (fs/cpSync dir d #js {:recursive true}) d))
(defn packs [dir] (mapv #(path/join dir "blocks" %) (sort (filter #(str/starts-with? % "pack-") (fs/readdirSync (path/join dir "blocks"))))))
(let [dir (file "old-dates") src (fresh "old-dates-src" {"a" "one" "b" "two" "c" (stream "c" 9000)})]
  (doseq [[f seconds] {"a" -32400 "b" -0.5 "c" -2000000000}] (fs/utimesSync (path/join src f) seconds seconds))
  (check "saves files dated before 1970" (= 0 (.-status (save-dir dir src))))
  (check "and reads them" (and (whole? dir) (= 3 (count (str/split-lines (text (native "list" dir (file "key"))))))))
  (check "and sees them unchanged" (= "unchanged\n" (text (save-dir dir src)))))
(let [dir (file "harm") files (into {} (map (fn [k] [(str "d" (mod k 7) "/f" k) (stream (str "h" k) 5000)]) (range 300)))
      src (fresh "harm-src" (assoc files "long" (stream "long" 3000000)))]
  (save-dir dir src)
  (let [pack (first (packs dir)) size (.-size (fs/statSync pack))]
    (doseq [at (map #(+ 60 (quot (* % (- size 60)) 40)) (range 40))]
      (let [d (copy-of dir) fd (fs/openSync (first (packs d)) "r+") b (js/Buffer.alloc 1)]
        (fs/readSync fd b 0 1 at) (fs/writeSync fd (js/Buffer.from #js [(bit-xor 64 (aget b 0))]) 0 1 at) (fs/closeSync fd)
        (let [[^js r out] (restored d) got (when (fs/existsSync out) (filter #(.isFile %) (fs/readdirSync out #js {:recursive true :withFileTypes true})))
              right (filter (fn [^js e] (let [p (path/relative out (path/join (.-parentPath e) (.-name e)))] (.equals (fs/readFileSync (path/join out p)) (fs/readFileSync (path/join src p))))) got)]
          (check (str "a byte damaged at " at " is reported") (and (not= 0 (.-status r)) (nil? (.-signal r))))
          (check (str "damaged at " at ": what is restored is right") (= (count got) (count right)))
          (when (< at (- size 400000)) (check (str "damaged at " at ": most is not lost, or the report says the pack is") (or (> (count right) 290) (re-find #"pack-|cid" (.toString (.-stderr r))))))
          (when (= at 60) (println "example of a damaged restore:" (count right) "of 301," (.-status r)))
          ;; Saving again with every file read repairs the data, when the damage is in a file's bytes.
          (when (re-find #"^awaifs: not restored" (.toString (.-stderr r)))
            (doseq [^js e (fs/readdirSync src)] e)
            (cp/spawnSync program #js ["save-dir" d (file "key") src "2"] #js {:env (js/Object.assign #js {} js/process.env #js {:AWAI_ALL "1"})})
            (check (str "damaged at " at ": saving everything again repairs it") (= 0 (.-status (first (restored d)))))))
        (fs/rmSync d #js {:recursive true}))))
  (doseq [n ["a" "b"]] (let [d (copy-of dir)] (fs/unlinkSync (first (packs d))) (let [[^js r] (restored d)] (check (str "no pack " n) (not= 0 (.-status r)))) (fs/rmSync d #js {:recursive true}))))
(let [dir (file "wrong") src (fresh "wrong-src" (into {} (map (fn [k] [(str "f" k) (str k)]) (range 30)))) none (file "wrong-none")]
  (fs/mkdirSync none)
  (check "refuses a drive that isn't there" (not= 0 (.-status (first (restored (file "wrong-path"))))))
  (check "and doesn't make it" (not (fs/existsSync (file "wrong-path"))))
  (save-dir dir src)
  (check "refuses to save that everything is gone" (refused? (save-dir dir none) "Nothing was saved"))
  (doseq [k (range 20)] (fs/unlinkSync (path/join src (str "f" k))))
  (check "refuses to save that most is gone" (refused? (save-dir dir src) "20 of 30"))
  (check "unless told to" (= 0 (.-status (save-dir dir src "--remove"))))
  (check "and then it is" (= 10 (count (str/split-lines (text (native "list" dir (file "key")))))))
  (let [min (fn [n] (cp/spawnSync program #js ["list" dir (file "key")] #js {:env (js/Object.assign #js {} js/process.env #js {:AWAI_MIN_SEQUENCE n})}))]
    (check "accepts a new enough commit" (= 0 (.-status (min "2"))))
    (check "refuses an older one" (refused? (min "3") "older than expected")))
  (fs/rmSync (path/join dir "head-00000001")) (fs/rmSync (path/join dir "head-00000002"))
  (check "refuses a drive that lost its heads" (refused? (native "list" dir (file "key")) "nothing is saved here")))
(let [dir (file "kept") src (fresh "kept-src" {"run" "#!/bin/sh" "AFile" "1" "x" "x"})]
  (fs/chmodSync (path/join src "run") 493) (fs/utimesSync (path/join src "run") 1000000000.123 1000000000.123)
  (save-dir dir src)
  (let [[_ out] (restored dir) st (fs/statSync (path/join out "run"))]
    (check "restores the mode" (= 493 (bit-and 511 (.-mode st))))
    (check "restores the time" (= 1000000000123 (js/Math.round (.-mtimeMs st)))))
  (fs/chmodSync (path/join src "x") 384)
  (check "sees a changed mode" (not= "unchanged\n" (text (save-dir dir src))))
  (fs/chmodSync (path/join src "x") 0)
  (fs/writeFileSync (file "ops") (str "Afold\u0000" (file "f") "\u00000\u0000420\u0000AFOLD\u0000" (file "f") "\u00000\u0000420\u0000Tfold\u0000red\u0000Tx\u0000--x\u0000Tx\u0000red\u0000"))
  (native "save" dir (file "key") (file "ops") 5)
  (let [[^js r out] (restored dir)]
    (check "names that differ only in case: the rest is restored, and it is said" (and (not= 0 (.-status r)) (= "1" (fs/readFileSync (path/join out "AFile") "utf8")) (str/includes? (.toString (.-stderr r)) "not restored: fold"))))
  (check "a tag may begin with two dashes" (= "x\n" (text (native "search" dir (file "key") 10 "" "" "red" "--x"))))
  (fs/utimesSync (path/join src "x") 5 5)
  (check "names a file it cannot open" (refused? (save-dir dir src "--remove") (path/join src "x"))))
(let [dir (file "busy") src (fresh "busy-src" {"f" (js/Buffer.alloc 60000000 1)})]
  ;; Rewritten all the while: a save must fail, or be of one time.
  (let [^js writer (cp/spawn "node" #js ["-e" (str "const fs=require('fs');const fd=fs.openSync(" (pr-str (path/join src "f")) ",'r+');for(let k=2;;k=k%250+1)fs.writeSync(fd,Buffer.alloc(60000000,k),0,60000000,0)")])]
    (cp/spawnSync "sleep" #js ["0.5"])
    (doseq [k (range 6)]
      (let [^js r (save-dir dir src)]
        (if (= 0 (.-status r))
          (let [data (.-stdout (native "cat" dir (file "key") "f"))] (check (str "busy " k ": one time") (.equals data (js/Buffer.alloc 60000000 (aget data 0)))))
          (check (str "busy " k ": it says so") (and (refused? r "nothing could be saved") (refused? r "not saved, as it cannot be read or is changing") (= "" (text r)))))))
    (.kill writer "SIGKILL")))
(let [dir (file "long-pack") src (fresh "long-pack-src" {"f" "x"})] ; a pack that ends with its page
  (save-dir dir src)
  (let [pack (first (packs dir)) pad (- 16384 (mod (.-size (fs/statSync pack)) 16384))]
    (fs/appendFileSync pack (js/Buffer.alloc pad 255))
    (check "a pack that ends badly at a page's end" (let [^js r (native "list" dir (file "key"))] (and (refused? r nil) (nil? (.-signal r)))))))

;; ---- 7. what its second look found
(defn shell [command] (cp/spawnSync "sh" #js ["-c" command]))
(let [dir (file "closed") src (fresh "closed-src" (into {} (map (fn [k] [(str "f" k) (stream (str "q" k) 3000)]) (range 200)))) q #(str "'" % "'")
      right? (fn [out] (every? (fn [k] (let [p (path/join out (str "f" k))] (and (fs/existsSync p) (.equals (stream (str "q" k) 3000) (fs/readFileSync p))))) (range 200)))]
  (doseq [closed ["<&-" ">&-" "2>&-" "<&- >&- 2>&-"] threads [0 6]]
    (let [d (file (str "closed" (swap! step inc))) run (fn [& xs] (shell (str "AWAI_THREADS=" threads " " (str/join " " (map q (cons program xs))) " " closed))) out (str d "-out")]
      (check (str "saves with " closed) (= 0 (.-status (run "save-dir" d (file "key") src "1"))))
      (check (str "restores with " closed) (and (= 0 (.-status (run "restore" d (file "key") out))) (right? out)))))
  (native "save-dir" dir (file "key") src 1)
  (fs/writeFileSync (path/join src "f0") "changed")
  (native "save-dir" dir (file "key") src 2)
  (check "verifies, and says what" (= "commit 2, 200 files\n" (text (native "verify" dir (file "key")))))
  (let [at (fn [n & xs] (cp/spawnSync program (into-array xs) #js {:env (js/Object.assign #js {} js/process.env #js {:AWAI_SEQUENCE n})}))
        out (file "closed-old") old (at "1" "restore" dir (file "key") out)]
    (check "restores an older commit" (and (= 0 (.-status old)) (right? out)))
    (check "refuses one there isn't" (refused? (at "9" "list" dir (file "key")) nil))
    (check "refuses commit 0" (refused? (at "0" "list" dir (file "key")) "bad number"))
    (check "refuses a bad number" (refused? (at "x" "list" dir (file "key")) "bad number"))
    (check "a save follows the newest" (refused? (at "1" "save-dir" dir (file "key") src "3") "newest")))
  (doseq [[name harm] {"empty" #(fs/truncateSync % 0) "unreadable" #(fs/chmodSync % 0) "short" #(fs/truncateSync % 300000)}]
    (let [d (copy-of dir) out (file (str "o" (swap! step inc)))]
      (harm (second (packs d)))
      (check (str name " pack: verify says so") (not= 0 (.-status (native "verify" d (file "key")))))
      (let [^js r (native "restore" d (file "key") out)] (check (str name " pack: ends with an error, not a crash") (and (not= 0 (.-status r)) (nil? (.-signal r)))))
      (let [^js r (cp/spawnSync program #js ["restore" d (file "key") (str out "-1")] #js {:env (js/Object.assign #js {} js/process.env #js {:AWAI_SEQUENCE "1"})})]
        (check (str name " pack: the older commit is all restored, and the damage is reported") (and (not= 0 (.-status r)) (or (= name "short") (right? (str out "-1")))))))))
;; ---- 8. save-dir goes past what it cannot read
(let [dir (file "go-on") q (fn [k] (stream (str "g" k) (if (even? k) 100 30000)))
      src (fresh "go-on-src" (into {} (concat (map (fn [k] [(str "f" k) (q k)]) (range 90)) (map (fn [k] [(str "dir/f" k) (q k)]) (range 10)) [["dirt" "x"]])))
      listed (fn [] (set (map #(nth (str/split % #" ") 3) (str/split-lines (text (native "list" dir (file "key")))))))
      names (fn [] (set (concat (map #(str "f" %) (range 90)) (map #(str "dir/f" %) (range 10)) ["dirt"])))]
  (doseq [f ["f4" "f5"]] (fs/chmodSync (path/join src f) 0))
  (doseq [threads [0 6]]
    (let [d (file (str "go-on-" threads)) ^js r (native-env threads "save-dir" d (file "key") src 1) out (file (str "go-on-out" threads))]
      (check "saves the rest, and says so" (and (= 3 (.-status r)) (str/starts-with? (text r) "1 ") (str/includes? (.toString (.-stderr r)) "f4") (str/includes? (.toString (.-stderr r)) "f5")))
      (check "verifies" (= "commit 1, 99 files\n" (text (native "verify" d (file "key")))))
      (native "restore" d (file "key") out)
      (check "restores the rest" (and (every? (fn [k] (let [p (path/join out (str "f" k))] (if (#{4 5} k) (not (fs/existsSync p)) (.equals (q k) (fs/readFileSync p))))) (range 90)) (whole? d)))))
  (doseq [f ["f4" "f5"]] (fs/chmodSync (path/join src f) 420))
  (check "saves all" (= 0 (.-status (save-dir dir src))))
  (check "has all" (= (names) (listed)))
  (doseq [f ["f4" "f5"]] (fs/writeFileSync (path/join src f) "new") (fs/chmodSync (path/join src f) 0))
  (fs/chmodSync (path/join src "dir") 0)
  (fs/unlinkSync (path/join src "f6"))
  (let [^js r (save-dir dir src)]
    (check "a directory that can't be read isn't taken as emptied" (and (= 3 (.-status r)) (= (disj (names) "f6") (listed))))
    (check "a file that can't be read keeps what was saved" (and (.equals (q 4) (.-stdout (native "cat" dir (file "key") "f4"))) (.equals (q 5) (.-stdout (native "cat" dir (file "key") "f5"))))))
  (let [^js r (save-dir dir src)] (check "when nothing can be saved: an error, no commit" (and (not= 0 (.-status r)) (= "" (text r)) (= 2 (sequence-of dir)))))
  (fs/chmodSync (path/join src "dir") 493) (doseq [f ["f4" "f5"]] (fs/chmodSync (path/join src f) 420))
  (check "then all is saved" (= 0 (.-status (save-dir dir src))))
  (check "and right" (and (= "new" (text (native "cat" dir (file "key") "f4"))) (whole? dir))))

;; A directory that opens but can't be listed, and the guard against saving that most files are gone.
(let [dir (file "held") src (fresh "held-src" (into {} (concat (map (fn [k] [(str "in/f" k) "x"]) (range 60)) (map (fn [k] [(str "f" k) "y"]) (range 41)))))
      count-of (fn [] (count (str/split-lines (text (native "list" dir (file "key"))))))]
  (save-dir dir src)
  (doseq [mode [0 292]]
    (fs/chmodSync (path/join src "in") mode)
    (let [^js r (save-dir dir src)] (check "a directory that can't be listed is kept" (and (= 3 (.-status r)) (str/includes? (.toString (.-stderr r)) "src/in") (= 101 (count-of))))))
  (doseq [k (range 40)] (fs/unlinkSync (path/join src (str "f" k))))
  (check "what can't be read doesn't count as still there" (and (refused? (save-dir dir src) "--remove") (= 101 (count-of))))
  (fs/chmodSync (path/join src "in") 493))
(let [dir (file "lost-place") q (fn [k] (stream (str "p" k) 100000)) src (fresh "lost-place-src" (into {} (map (fn [k] [(str "f" k) (q k)]) (range 10))))]
  (save-dir dir src)
  (let [pack (first (packs dir)) data (fs/readFileSync pack)
        at (loop [k 0 at 18] (if (= k 4) at (recur (inc k) (.indexOf data (js/Buffer.from "01551220" "hex") (inc at)))))]
    (aset data (- at 3) 255) (aset data (- at 2) 255) (aset data (- at 1) 255) ; the length before a block
    (fs/chmodSync pack 420) (fs/writeFileSync pack data)
    (let [[^js r out] (restored dir) right (filter (fn [k] (let [p (path/join out (str "f" k))] (and (fs/existsSync p) (.equals (q k) (fs/readFileSync p))))) (range 10))]
      (check "losing the place in a pack costs one file" (and (not= 0 (.-status r)) (= 9 (count right)) (= 9 (count (fs/readdirSync out))))))))

(println (pr-str @counts))
(when (pos? (:bad @counts)) (js/process.exit 1))
