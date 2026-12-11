(ns awai.graph.service-test
  (:require [cljs.test :refer [deftest is testing async]]
            [clojure.string :as str]
            [awai.graph.drive :as drive]
            [awai.graph.drive-test :refer [code open random read-bytes text source with-dir]]
            [awai.graph.service :as service]
            ["node:crypto" :as crypto]
            ["node:fs" :as fs]
            ["node:http" :as http]
            ["node:os" :as os]
            ["node:path" :as path]))

(defn slow-children "What `children` should be, from the whole list." [d head dir]
  (let [under (if (= dir "") "" (str dir "/"))]
    (->> (drive/files d head) (map :path) (filter #(str/starts-with? % under)) (map #(first (str/split (subs % (count under)) #"/")))
         distinct sort vec)))
(defn names [items] (mapv #(last (str/split (:path %) #"/")) items))

(deftest directories-list-their-children
  (with-dir
    (fn [dir]
      (let [d (open dir)
            ;; Names around "/" in the character order, where a directory's contents are not next to it.
            paths (concat ["a" "b/x" "b/y/z" "b-/x" "b.txt" "b0" "b!/q" "c/b/x" "日本/語" "日本.txt" "b/y.txt"]
                          (for [i (range 300)] (str "many/d" (mod i 7) "/f" i)) (for [i (range 200)] (str "flat/f" i)))
            head (drive/commit! d nil (into {} (map (fn [p] [p (text p)])) paths) 0)]
        (doseq [under ["" "a" "b" "b-" "b/y" "c" "c/b" "many" "many/d3" "flat" "日本" "nothing"]]
          (is (= (slow-children d head under) (vec (sort (names (drive/children d head under))))) under)
          (let [all (vec (drive/children d head under))]
            (dotimes [i (count all)]
              (when-not (= (subvec all (inc i)) (vec (drive/children d head under (drive/after (nth all i))))) (is false [under i])))))
        (is (= {:path "b" :dir? true} (drive/item d head "b")))
        (is (= "a" (:path (drive/item d head "a"))))
        (is (nil? (drive/item d head "b/nothing")))
        (is (= [] (vec (drive/children d nil ""))))
        (is (= :invalid-path (code #(drive/children d head "../x"))))
        (testing "a version changes exactly when the file does"
          (let [of #(:version (drive/item d % "a"))
                same (drive/commit! d head {"a" (text "a")} 0) other (drive/commit! d same {"a" (text "!")} 0)]
            (is (= (of head) (of same)))
            (is (not= (of head) (of other)))))))))

(deftest changes-are-the-difference
  (with-dir
    (fn [dir]
      (let [d (open dir) all (fn [head] (into {} (map (juxt :path identity)) (mapcat #(drive/children d head %) (cons "" (distinct (mapcat #(reductions (fn [a b] (str a "/" b)) (butlast (str/split (:path %) #"/"))) (drive/files d head)))))))
            h0 (drive/commit! d nil (into {} (for [i (range 400)] [(str "d" (mod i 20) "/f" i) (text (str i))])) 0)
            heads (reductions (fn [head i]
                                (drive/commit! d head
                                               (merge {(str "d1/new" i) (text "n") "d0/f0" (text (str "v" i)) (str "e/" i "/x") (text "x")}
                                                      ;; the whole of one directory goes
                                                      (into {} (for [{p :path} (drive/files d head (str "d" (+ 5 i)))] [p nil])))
                                               0))
                              h0 (range 4))
            newest (last heads)]
        (doseq [old heads]
          (let [{:keys [updated removed]} (drive/changes d newest (:sequence old) 100)
                applied (into (apply dissoc (all old) (map :path removed)) (map (juxt :path identity)) updated)]
            (is (= (all newest) applied) (str "from " (:sequence old)))
            (is (every? #(not (contains? (all newest) (:path %))) removed))))
        (is (= {:updated [] :removed []} (drive/changes d newest (:sequence newest) 100)))
        (is (= (all newest) (into {} (map (juxt :path identity)) (:updated (drive/changes d newest 0 100)))))
        (is (nil? (drive/changes d newest 1 2)) "too far back")))))

(def token (apply str (repeat 64 "t")))
(defn ask
  ([port body] (ask port body {}))
  ([port body {:keys [method url headers]}]
   (js/Promise.
    (fn [resolve]
      (let [request (http/request #js {:host "127.0.0.1" :port port :method (or method "POST") :path (or url "/")
                                       :headers (clj->js (merge {"authorization" (str "Bearer " token)} headers))}
                                  (fn [^js response]
                                    (let [parts (atom [])]
                                      (.on response "data" #(swap! parts conj %))
                                      (.on response "error" #(resolve {:status :broken}))
                                      (.on response "end" #(resolve {:status (.-statusCode response) :body (js/Buffer.concat (into-array @parts))})))))]
        (.on request "error" #(resolve {:status :broken}))
        (.end request (if (string? body) body (js/JSON.stringify (clj->js body)))))))))
(defn json [reply] (js->clj (js/JSON.parse (.toString (:body reply))) :keywordize-keys true))

(deftest serves-only-its-own-reader
  (async done
    (let [dir (fs/mkdtempSync (path/join (os/tmpdir) "awai-service-")) d (open dir) big (random 700000)
          head (drive/commit! d nil (into {"big" (source big) "dir/x" (text "x")} (for [i (range 1201)] [(str "many/" i) (text "y")])) 0)
          version (:version (drive/item d head "big")) server (atom nil)]
      (reset! server (service/start
       d token 0
       (fn [port]
         (-> (js/Promise.all
              (into-array
               [(ask port {:op "head"})                                             ; 0
                (ask port {:op "list" :path ""})
                (ask port {:op "list" :path "many"})
                (ask port {:op "read" :path "big" :version version})
                (ask port {:op "read" :path "big" :version "old"})
                (ask port {:op "read" :path "dir" :version version})                ; 5
                (ask port {:op "item" :path "nothing"})
                (ask port {:op "changes" :since 0})
                (ask port {:op "changes" :since 9})
                ;; refused
                (ask port {:op "head"} {:headers {"authorization" "Bearer wrong"}})
                (ask port {:op "head"} {:headers {"authorization" ""}})             ; 10
                (ask port {:op "head"} {:headers {"origin" "http://example.com"}})
                (ask port {:op "head"} {:headers {"host" "example.com"}})
                (ask port {:op "head"} {:method "PUT"})
                (ask port {:op "head"} {:url "/x"})
                (ask port "{")                                                      ; 15
                (ask port "null")
                (ask port {:op "delete" :path "big"})
                (ask port {:op "list" :path "../x"})
                (ask port {:op "list" :path 3})
                (ask port (apply str (repeat 20000 " ")))]))                        ; 20
             (.then (fn [replies]
                      (let [r (vec replies)]
                        (is (= {:sequence 1} (json (r 0))))
                        (is (= [["big" nil] ["dir" true] ["many" true]] (mapv (juxt :path :dir?) (:items (json (r 1))))))
                        (is (= (let [name (nth (sort (map str (range 1201))) 499)] [500 (str "many/" name) (str name "\u0000")]) (let [{:keys [items next]} (json (r 2))] [(count items) (:path (last items)) next])))
                        (is (and (= 200 (:status (r 3))) (zero? (.compare js/Buffer big (:body (r 3))))))
                        (is (= [409 404] (mapv :status [(r 4) (r 5)])))
                        (is (= {:sequence 1 :item nil} (json (r 6))))
                        (is (= 1205 (count (:updated (json (r 7))))))
                        (is (= {:sequence 1 :expired true} (json (r 8))))
                        (is (= [401 401 400 400 400 400 400 400 400 400 400] (mapv :status (subvec r 9 20))))
                        (is (= :broken (:status (r 20))))
                        ;; Damage the last chunk's bytes on the disk.
                        (let [pack (path/join dir "blocks" "pack-00000001.car") bytes (fs/readFileSync pack)]
                          (doseq [i (range 600000 690000)] (aset bytes i (bit-xor 1 (aget bytes i))))
                          (fs/writeFileSync pack bytes))
                        (js/Promise.all #js [(ask port {:op "read" :path "big" :version version}) (ask port {:op "head"})]))))
             (.then (fn [[damaged after]]
                      (is (not (and (= 200 (:status damaged)) (= 700000 (.-length (:body damaged))))) "a damaged file never arrives whole")
                      (is (= 200 (:status after)) "and the service goes on")))
             (.catch (fn [e] (is false (str e))))
             (.then (fn [] (.closeAllConnections @server) (.close @server) (fs/rmSync dir #js {:recursive true}) (done))))))))))
