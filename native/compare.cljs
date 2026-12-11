(ns compare
  "AWAI-4403: the native program against the .cljc implementation, on the same synthetic data.
    nbb -cp src native/compare.cljs <program> <empty directory>
  Without compression both must make exactly the same commit: its ref covers every byte below it. With compression the
  bytes may differ, so each must read what the other wrote."
  (:require [awai.graph.drive :as drive] [awai.graph.tags :as tags] [awai.wnfs.batch-store :as batch] [awai.wnfs.private-tree :as tree]
            [clojure.string :as str]
            ["node:child_process" :as cp] ["node:crypto" :as crypto] ["node:fs" :as fs] ["node:path" :as path]))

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
  (let [out (file "once")] (native "restore" good (file "key") out) (check "a restore never replaces a file" (refused? (native "restore" good (file "key") out) "cannot create a file"))))

(println (pr-str @counts))
(when (pos? (:bad @counts)) (js/process.exit 1))
