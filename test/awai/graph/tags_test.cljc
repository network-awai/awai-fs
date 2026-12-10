(ns awai.graph.tags-test
  (:require [cljs.test :refer [deftest is testing]]
            [awai.graph.drive :as drive]
            [awai.graph.drive-test :refer [code with-dir open memory-drive text]]
            [awai.graph.object :as o]
            [awai.graph.tags :as tags]
            ["node:fs" :as fs]
            ["node:path" :as path]
            ["node:sqlite" :refer [DatabaseSync]]))

(defn files [& ps] (into {} (map (fn [p] [p (text p)])) ps))
(defn synced
  ([d head] (synced (tags/open-index) d head))
  ([idx d head] (tags/sync-index! idx (:ctx d) (:tags head)) idx))

(deftest tags-follow-commits
  (with-dir
    (fn [dir]
      (let [d (open dir)
            h1 (drive/commit! d nil (files "a/1" "a/2" "ab" "b") 0 {:tags [["a/1" "red" true] ["a/2" "red" true] ["a/2" "big" true] ["ab" "red" true] ["b" "big" true]]})
            idx (synced d h1)
            find #(tags/search idx %)]
        (is (= ["a/1" "a/2" "ab"] (find {:all ["red"]})))
        (is (= ["a/2"] (find {:all ["red" "big"]}) (find {:all ["big" "red" "big"]})))
        (is (= ["a/1" "ab"] (find {:all ["red"] :none ["big"]})))
        (is (= ["a/1" "a/2"] (find {:all ["red"] :dir "a"})))
        (is (= ["ab"] (find {:all ["red"] :after "a/2"})))
        (is (= ["a/1"] (find {:all ["red"] :limit 1})))
        (is (= [] (find {:all ["none"]})))
        (is (= [["big" 2] ["red" 3]] (tags/all-tags idx)))
        (testing "removing a tag, a file, and re-adding the file"
          (let [h2 (drive/commit! d h1 {"b" nil} 0 {:tags [["a/1" "red" false] ["ab" "x" true] ["ab" "x" false]]})]
            (synced idx d h2)
            (is (= ["a/2" "ab"] (find {:all ["red"]})))
            (is (= [] (tags/tags-of idx "b")))
            (let [h3 (drive/commit! d h2 (files "b") 0)]
              (is (= (:tags h2) (:tags h3)) "untouched tags add nothing")
              (is (= [] (tags/tags-of (synced idx d h3) "b"))))))
        (testing "tag-only commits keep the files"
          (let [head (drive/head d) after (drive/commit! d head {} 0 {:tags [["ab" "later" true]]})]
            (is (= (:root head) (:root after)))
            (is (= ["later" "red"] (tags/tags-of (synced idx d after) "ab")))))
        (testing "the index can go back to an older commit, and is then the same as a new one"
          (is (= (tags/all-tags (synced d h1)) (tags/all-tags (synced idx d h1)))))
        (testing "and to none"
          (is (= [] (tags/all-tags (synced idx d nil)))))))))

(deftest index-matches-a-model
  (with-dir
    (fn [dir]
      (let [d (memory-drive dir) ps (mapv #(str "f" %) (range 30)) names ["a" "b" "c" "é" "x y"]
            idx (tags/open-index (path/join dir "index.sqlite"))
            step (fn [[head model] i]
                   (let [remove-file (when (and (odd? i) head) (rand-nth (vec (map :path (drive/files d head)))))
                         live (remove #{remove-file} (if head (map :path (drive/files d head)) ps))
                         changes (if head {remove-file nil} (apply files ps))
                         changes (dissoc changes nil)
                         ops (vec (repeatedly 12 #(vector (rand-nth (vec live)) (rand-nth names) (rand-nth [true true false]))))
                         head (drive/commit! d head changes 0 {:tags ops})
                         model (reduce (fn [m [p t add?]] (update m p (fnil (if add? conj disj) #{}) t)) (dissoc model remove-file) ops)]
                     (when (zero? (rand-int 3)) (synced idx d head))
                     [head model]))
            [head model] (reduce step [nil {}] (range 14))]
        (doseq [idx [(synced idx d head) (synced d head)]]
          (doseq [p ps] (is (= (get model p #{}) (set (tags/tags-of idx p)))))
          (doseq [x names y names]
            (is (= (sort (for [[p ts] model :when (and (ts x) (ts y))] p)) (tags/search idx {:all [x y]})))
            (is (= (sort (for [[p ts] model :when (and (ts x) (not (ts y)))] p)) (tags/search idx {:all [x] :none [y]})))))))))

(deftest a-long-log-is-split
  (with-dir
    (fn [dir]
      (let [d (memory-drive dir) ps (mapv #(str "dir/" (apply str (repeat 900 "x")) %) (range 600))
            head (drive/commit! d nil (into {} (map (fn [p] [p (text "")])) ps) 0 {:tags (mapv #(vector % "t" true) ps)})]
        (is (some? (:parent (tags/load-entry (:ctx d) (:tags head)))))
        (is (= (sort ps) (tags/search (synced d head) {:all ["t"] :limit 10000})))
        (testing "copying keeps the log"
          (let [to (open (path/join dir "copy"))]
            (drive/copy-live! d to 1)
            (is (= 600 (count (tags/search (synced to (drive/head to)) {:all ["t"] :limit 10000}))))))))))

(deftest invalid-tags-are-refused
  (with-dir
    (fn [dir]
      (let [d (memory-drive dir) head (drive/commit! d nil (files "a" "b") 0)
            tag (fn [p t] (code #(drive/commit! d head {} 0 {:tags [[p t true]]})))]
        (doseq [t ["" nil 5 "a\nb" "\ud800" (apply str (repeat 129 "x"))]] (is (= :invalid-tag (tag "a" t)) (pr-str t)))
        (is (= :missing-path (tag "nope" "x")))
        (is (= :invalid-path (tag "../a" "x")))
        (is (= :missing-path (code #(drive/commit! d head {"a" nil} 0 {:tags [["a" "x" true]]}))))
        (is (= 1 (:sequence (drive/head d))) "nothing was saved")
        (let [idx (tags/open-index)]
          (doseq [q [{} {:all []} {:all ["a"] :limit 0} {:all ["a"] :limit 10001} {:all (repeat 40 "a")}]]
            (is (= :invalid-search (code #(tags/search idx q)))))
          (is (= [] (tags/search idx {:all ["' OR 1=1 --"]}))))
        (testing "equal-looking tags are one tag"
          (let [head (drive/commit! d head {} 0 {:tags [["a" "é" true] ["b" "é" true]]})]
            (is (= [["é" 2]] (tags/all-tags (synced d head))))))
        (testing "hostile log entries, made with the owner's secret"
          (doseq [[expected value] [[:invalid-tag-log #js [nil #js []]] [:invalid-tag-log #js [nil #js [#js ["a" "t" 2]]]]
                                    [:invalid-tag-log #js [nil #js [#js ["a" nil 1]]]] [:invalid-tag-log #js [nil #js [#js ["a" "é" 1]]]]
                                    [:invalid-path #js [nil #js [#js ["/a" "t" 1]]]] [:invalid-ref #js [#js [1] #js [#js ["a" "t" 1]]]]]]
            (let [ref (o/put! (:ctx d) "tags" (o/encode value)) idx (tags/open-index)]
              (is (= expected (code #(tags/sync-index! idx (:ctx d) ref))))
              (is (= [] (tags/all-tags idx))))))))))

(deftest a-failed-sync-changes-nothing
  (with-dir
    (fn [dir]
      (let [d (memory-drive dir) h1 (drive/commit! d nil (files "a") 0 {:tags [["a" "one" true]]})
            h2 (drive/commit! d h1 {} 0 {:tags [["a" "two" true]]}) h3 (drive/commit! d h2 {} 0 {:tags [["a" "three" true]]})
            idx (synced d h1) good @(:blocks d) key (.toString (o/ref-cid (:tags h2)))]
        (reset! (:blocks d) (dissoc good key))
        (is (= :missing-block (code #(synced idx d h3))))
        (is (= ["one"] (tags/tags-of idx "a")))
        (reset! (:blocks d) good)
        (testing "stopping in the middle of applying"
          (let [fetches (atom 0) ctx (update-in (:ctx d) [:store :get-u8] (fn [get] (fn [cid] (if (= 4 (swap! fetches inc)) (throw (js/Error. "stop")) (get cid)))))]
            (is (= :stop (code #(tags/sync-index! idx ctx (:tags h3)))))
            (is (= ["one"] (tags/tags-of idx "a")))))
        (is (= ["one" "three" "two"] (tags/tags-of (synced idx d h3) "a")))))))

(deftest index-files
  (with-dir
    (fn [dir]
      (let [d (memory-drive dir) head (drive/commit! d nil (files "a") 0 {:tags [["a" "one" true]]})
            file (path/join dir "index.sqlite") idx (synced (tags/open-index file) d head)]
        (tags/close-index! idx)
        (let [again (tags/open-index file)] (is (= ["one"] (tags/tags-of again "a"))) (tags/close-index! again))
        (testing "damaged or foreign files are refused and kept"
          (let [size (.-size (fs/statSync file))]
            (fs/writeFileSync file (js/Buffer.alloc size 7))
            (is (= :invalid-index (code #(tags/open-index file))))
            (is (= size (.-size (fs/statSync file)))))
          (let [other (path/join dir "other.sqlite") db (DatabaseSync. other)]
            (.exec db "CREATE TABLE mine (x)") (.close db)
            (is (= :invalid-index (code #(tags/open-index other))))))
        (fs/rmSync file)
        (is (= ["one"] (tags/tags-of (synced (tags/open-index file) d head) "a")))))))
