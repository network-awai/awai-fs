;; AWAI-4419: Run Ayatori (kotoba-lang/kotoba, lib/kotoba.ayatori) over saved File, Tag, Link records.
;; Usage:
;;   java -Xmx1g -cp CP clojure.main bench/query/ayatori-records.clj RECORDS.edn --check QUERIES.edn
;;   java -Xmx1g -cp CP clojure.main bench/query/ayatori-records.clj RECORDS.edn --bench A Z
(require '[ayatori.query :as a] '[kotobase.query.bridge :as bridge] '[kotobase.store :as st] '[clojure.edn :as edn] '[clojure.java.io :as io] '[clojure.string :as str])

(defn ms [t] (/ (- (System/nanoTime) t) 1e6))

(def data (edn/read-string (slurp (first *command-line-args*))))
(def colls
  {"File" (into {} (map (fn [f] [(:path f) f])) (:files data))
   "Tag"  (into {} (map (fn [t] [(:tagId t) t])) (:tags data))
   "Link" (into {} (map (fn [l] [(:linkId l) l])) (:links data))})

(def store
  (reify st/IStore
    (-get [_ coll k] (get-in colls [coll k]))
    (-list [_ coll] (vec (keys (get colls coll))))))

(def db (a/materialize store ["File" "Tag" "Link"] 1000000))
(defn all [_] true)
(defn q [query & in] (bridge/q db query all (vec in)))

(defn json-str [v]
  (cond
    (nil? v) "null"
    (boolean? v) (if v "true" "false")
    (number? v) (str v)
    (string? v) (str "\"" (-> v (str/replace "\\" "\\\\") (str/replace "\"" "\\\"") (str/replace "\n" "\\n") (str/replace "\r" "\\r") (str/replace "\t" "\\t")) "\"")
    (keyword? v) (json-str (str v))
    (sequential? v) (str "[" (str/join "," (map json-str v)) "]")
    (set? v) (json-str (vec (sort-by pr-str v)))
    (map? v) (str "{" (str/join "," (map (fn [[k val]] (str (json-str (if (keyword? k) (name k) (str k))) ":" (json-str val))) v)) "}")
    :else (json-str (str v))))

(defn steps-out [n]
  (into [] (for [i (range 1 (inc n))]
    {:find '[?p] :in '[?s]
     :where (into [] (for [k (range i)]
                       (let [l (symbol (str "?l" k))
                             a (if (= k 0) '?s (symbol (str "?m" k)))
                             b (if (= (inc k) i) '?p (symbol (str "?m" (inc k))))]
                         [[l :src a] [l :dst b]])))
     })))

(defn flat-steps [n out?]
  (into [] (for [i (range 1 (inc n))]
    {:find '[?p] :in '[?s]
     :where (into [] (mapcat (fn [k]
                               (let [l (symbol (str "?l" k))
                                     a (if (= k 0) '?s (symbol (str "?m" k)))
                                     b (if (= (inc k) i) '?p (symbol (str "?m" (inc k))))]
                                 (if out? [[l :src a] [l :dst b]] [[l :dst a] [l :src b]])))
                             (range i)))})))

(defn hop [n out? s]
  (disj (into #{} (mapcat #(map first (q % s))) (flat-steps n out?)) s))

(def reach-out-rules
  '[[(reach ?a ?b) [?l :src ?a] [?l :dst ?b]]
    [(reach ?a ?c) [?l :src ?a] [?l :dst ?b] (reach ?b ?c)]])

(def reach-in-rules
  '[[(reach-in ?a ?b) [?l :dst ?a] [?l :src ?b]]
    [(reach-in ?a ?c) [?l :dst ?a] [?l :src ?b] (reach-in ?b ?c)]])

(defn walk-in [s]
  (loop [seen #{s} edge #{s}]
    (if (empty? edge) (disj seen s)
      (let [n (into #{} (comp (mapcat (fn [p] (map first (q '{:find [?k] :in [?s] :where [[?l :dst ?s] [?l :src ?k]]} p))))
                              (remove seen)) edge)]
        (recur (into seen n) n)))))

(def mode (second *command-line-args*))
(cond
  (= mode "--check")
  (let [specs (edn/read-string (slurp (nth *command-line-args* 2)))
        out (into {}
                  (map (fn [{:keys [name query inputs hide-tag]}]
                         (let [vis (if hide-tag (fn [d] (not= (:o d) hide-tag)) all)
                               res (bridge/q db query vis (vec (or inputs [])))
                               ordered? (or (contains? query :order-by) (contains? query :limit))
                               norm (if ordered? (vec res) (vec (sort-by pr-str res)))]
                           [name norm])))
                  specs)]
    (println (json-str out)))

  (= mode "--bench")
  (let [A (nth *command-line-args* 2)
        Z (nth *command-line-args* 3)
        qs [["one tag" #(map first (q '{:find [?p] :where [[?t :tag "project=42"] [?t :path ?p]]}))]
            ["two tags" #(map first (q '{:find [?p] :where [[?t1 :tag "kind=3"] [?t1 :path ?p] [?t2 :tag "year=2024"] [?t2 :path ?p]]}))]
            ["name" #(map first (q '{:find [?p] :where [[?f :kotobase/coll "File"] [?f :path ?p] [(includes? ?p "file-0424")]]}))]
            ["links out, 1 step" #(hop 1 true A)]
            ["links out, 3 steps" #(hop 3 true A)]
            ["links out, all" #(disj (set (map first (q {:find '[?dst] :in '[?s] :where '[(reach ?s ?dst)] :rules reach-out-rules} A))) A)]
            ["links in, 3 steps" #(hop 3 false Z)]
            ["links in, all" #(walk-in Z)]]]
    (doseq [[n f] qs]
      (let [t (System/nanoTime) answer (doall (f)) one (ms t)
            times (loop [ts [] end (+ (System/nanoTime) 4000000000)]
                    (if (or (= 200 (count ts)) (> (System/nanoTime) end)) ts
                      (let [t (System/nanoTime)] (doall (f)) (recur (conj ts (ms t)) end))))
            half (sort (drop (quot (count times) 2) times))]
        (println (str n "\t" (format "%.4f" one) "\t" (format "%.4f" (nth half (quot (count half) 2))) "\t" (str/join "," (sort answer)))))))

  :else
  (do (binding [*out* *err*] (println "Expected --check or --bench")) (System/exit 2)))
(shutdown-agents)
