(ns awai.graph.saver-test
  (:require [cljs.test :refer [deftest is testing async]]
            [awai.graph.drive :as drive]
            [awai.graph.drive-test :refer [code open read-bytes text with-dir]]
            [awai.graph.saver :as saver]
            ["node:child_process" :as child]
            ["node:fs" :as fs]
            ["node:http" :as http]
            ["node:os" :as os]
            ["node:path" :as path]))

(defn put! [dir name content]
  (let [file (path/join dir name)]
    (fs/mkdirSync (path/dirname file) #js {:recursive true})
    (fs/writeFileSync file content)))
(defn save [d dir request] (saver/save! d dir (clj->js request) 0))
(defn contents [d]
  (let [head (drive/head d)] (into {} (map (fn [{:keys [path symlink target]}] [path (if symlink target (.toString (js/Buffer.from (read-bytes d head path))))])) (drive/files d head))))
(defn in-dirs [f] (with-dir (fn [dir] (with-dir (fn [source] (f dir source))))))

(deftest a-directory-is-mirrored
  (in-dirs
   (fn [dir source]
     (let [d (open dir)]
       (is (= {:sequence 0 :changed 0} (save d source {:op "save"})) "nothing to save is not a commit")
       (doseq [[name content] {"a" "1" "b/c" "2" "b/日本" "3" "empty" ""}] (put! source name content))
       (fs/symlinkSync "a" (path/join source "link"))
       (is (= {:sequence 1 :changed 5} (save d source {:op "save"})))
       (is (= {"a" "1", "b/c" "2", "b/日本" "3", "empty" "", "link" "a"} (contents d)))
       (is (= {:sequence 1 :changed 0} (save d source {:op "save"})))
       (put! source "a" "longer") (fs/rmSync (path/join source "b/c"))
       (is (= {:sequence 2 :changed 2} (save d source {:op "save"})))
       (is (= {"a" "longer", "b/日本" "3", "empty" "", "link" "a"} (contents d)))
       (testing "one file"
         (put! source "a" "named") (put! source "new/x" "not asked for")
         (is (= {:sequence 3 :changed 1} (save d source {:op "save-file" :path "a"})))
         (is (= {"a" "named", "b/日本" "3", "empty" "", "link" "a"} (contents d))))
       (testing "refused"
         (doseq [path ["../a" "/a" "" "b/../a"]] (is (= :invalid-path (code #(save d source {:op "save-file" :path path}))) path))
         (is (= :invalid-source-file (code #(save d source {:op "save-file" :path "b"}))))
         (is (= :invalid-source-file (code #(save d source {:op "save-file" :path "link"}))))
         (is (= :invalid-request (code #(save d source {:op "save-file"}))))
         (is (= :invalid-request (code #(save d source {:op "delete"}))))
         (is (= 3 (:sequence (drive/head d)))))))))

(deftest another-writer-goes-first
  (in-dirs
   (fn [dir source]
     (let [other (open dir) raced (atom 0)
           ;; Another commit takes the name just before this one would.
           racing (fn [times]
                    (assoc (open dir) :io (assoc drive/disk-io :publish
                                                 (fn [temp target]
                                                   (when (< @raced times)
                                                     (swap! raced inc)
                                                     (drive/commit! other (drive/head other) {(str "theirs" @raced) (text "t")} 0))
                                                   (fs/linkSync temp target)))))]
       (put! source "mine" "m")
       (is (= {:sequence 3 :changed 1} (save (racing 2) source {:op "save-file" :path "mine"})))
       (is (= {"mine" "m" "theirs1" "t" "theirs2" "t"} (contents (open dir))) "nobody's commit is lost")
       (reset! raced 0) (put! source "mine" "again")
       (is (= :head-conflict (code #(save (racing 99) source {:op "save-file" :path "mine"}))) "it gives up")
       (is (= "m" (get (contents (open dir)) "mine")))))))

;; The drive it warms up with must be left as it was, and nothing may stay behind.
(deftest warming-up-leaves-nothing
  (in-dirs
   (fn [dir source]
     (let [d (open dir) left #(set (filter (fn [name] (re-find #"^awai-warm-" name)) (fs/readdirSync (os/tmpdir)))) before (left)]
       (saver/warm-up! d)
       (is (= before (left)))
       (is (nil? (drive/head d)))
       (is (empty? @(:nodes (:ctx d))))
       (put! source "a" "1")
       (is (= {:sequence 1 :changed 1} (save d source {:op "save"})))
       (is (= {"a" "1"} (contents (open dir))))))))

(defn ask [socket body & [method]]
  (js/Promise. (fn [resolve]
                 (let [request (http/request #js {:socketPath socket :path "/" :method (or method "POST") :agent false}
                                             (fn [^js response]
                                               (let [parts (atom "")]
                                                 (.on response "data" #(swap! parts str %))
                                                 (.on response "end" #(resolve [(.-statusCode response) (js->clj (js/JSON.parse @parts) :keywordize-keys true)])))))]
                   (.on request "error" #(resolve [(.-code %)]))
                   (.end request (if (string? body) body (js/JSON.stringify (clj->js body))))))))
(defn start [opener source socket]
  (js/Promise. (fn [resolve reject] (let [server (volatile! nil)] (vreset! server (saver/start opener source socket #(resolve @server))) (.on ^js @server "error" reject)))))

(deftest it-answers-on-a-private-socket
  (async done
    (let [temp #(fs/mkdtempSync (path/join (os/tmpdir) "as-"))
          dir (temp) source (temp) private (temp) socket (path/join private "s")
          fail (atom nil) opened (atom 0) servers (atom [])
          opener (fn [] (swap! opened inc)
                   (assoc (open dir) :io (assoc drive/disk-io :sync (fn [fd] (if @fail (throw (js/Error. "disk")) (fs/fsyncSync fd))))))
          up #(.then (start opener source socket) (fn [server] (swap! servers conj server) server))]
      ;; A socket left by a process that was killed.
      (child/spawnSync js/process.execPath #js ["-e" (str "require('net').createServer().listen(" (js/JSON.stringify socket) ", () => process.kill(process.pid, 9))")])
      (is (fs/existsSync socket))
      (fs/chmodSync private 493)
      (is (= :socket-not-private (code #(saver/start opener source socket identity))))
      (fs/chmodSync private 448)
      (put! source "a" "1")
      (-> (up)
          (.then (fn [_] (ask socket {:op "save"})))
          (.then (fn [reply] (is (= [200 {:sequence 1 :changed 1}] reply)) (js/Promise.all (clj->js (map #(apply ask socket %) [["{"] ["null"] [{:op "x"}] [{:op "save-file" :path "../a"}] [{:op "save"} "PUT"] [(apply str (repeat 20000 " "))]])))))
          (.then (fn [replies]
                   (is (= [400 400 400 400 400 "ECONNRESET"] (mapv first replies)))
                   (is (= 1 @opened) "a bad request does not reopen the drive")
                   (.then (up) (constantly :started) (fn [e] (.-message e)))))
          (.then (fn [second-one] (is (= "already running" second-one)) (reset! opened 1)
                   (reset! fail true) (put! source "a" "22") (ask socket {:op "save"})))
          (.then (fn [reply]
                   (is (= [500 {:error "failed"}] reply) "what may not be durable is not reported as saved")
                   (is (= {"a" "1"} (contents (open dir))))
                   (reset! fail nil) (ask socket {:op "save"})))
          (.then (fn [reply]
                   (is (= [200 {:sequence 2 :changed 1}] reply))
                   (is (= 2 @opened))
                   (fs/rmSync (path/join dir "head-00000002")) (put! source "a" "333") (ask socket {:op "save"})))
          (.then (fn [reply] (is (= [500 {:error "head-rollback"}] reply)) (js/Promise.all #js [(ask socket {:op "save"}) (ask socket {:op "save"})])))
          (.then (fn [replies] (is (= [500 500] (mapv first replies)) "and it stays refused")))
          (.catch (fn [e] (is false (str e))))
          (.then (fn [] (doseq [^js s @servers] (.closeAllConnections s) (.close s)) (doseq [d [dir source private]] (fs/rmSync d #js {:recursive true})) (done)))))))
