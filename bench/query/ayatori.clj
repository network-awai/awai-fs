;; AWAI-4416: for bench/search.py. ayatori (kotoba-lang/kotoba, lib/kotoba.ayatori) on the JVM, its .cljk files named .cljc.
;; Arguments: the data, then a query to answer once; without one, each is timed until it is warm: name, first ms, warm ms, answer.
(require '[ayatori.query :as a] '[kotobase.query.bridge :as bridge] '[kotobase.store :as st] '[clojure.java.io :as io])
(defn ms [t] (/ (- (System/nanoTime) t) 1e6))
;; data.tsv: path, three tags, the paths linked to
(def files (with-open [r (io/reader (first *command-line-args*))]
  (into {} (map (fn [l] (let [[p k pr y & ls] (.split ^String l "\t")] [p {:kind k :project pr :year y :link (set ls)}]))) (line-seq r))))
(def store (reify st/IStore (-get [_ _ k] (files k)) (-list [_ _] (vec (keys files)))))
(def db (a/materialize store ["file"]))
(defn all [_] true)
(defn q [query & in] (map first (bridge/q db query all (vec in))))
(def A "d99/file-09999.txt") (def Z "d40/file-00040.txt")
(defn steps [n out?] ; a rule for each number of steps
  (into [] (for [i (range 1 (inc n))]
    {:find '[?p] :in '[?s] :where (into [['?x0 :kotobase/key '?s]]
       (concat (mapcat (fn [k] (let [a (symbol (str "?x" k)) b (symbol (str "?x" (inc k))) kb (symbol (str "?k" (inc k)))]
                  (if out? [[a :link kb] [b :kotobase/key kb]] [[a :kotobase/key kb] [b :link kb]]))) (range i))
               [[(symbol (str "?x" i)) :kotobase/key '?p]]))})))
(defn hop [n out? s] (disj (into #{} (mapcat #(q % s)) (steps n out?)) s))
(def down '[[(reach ?a ?k) [?a :link ?k]] [(reach ?a ?k) [?a :link ?m] [?b :kotobase/key ?m] (reach ?b ?k)]])
(defn walk [s next] ; the caller goes step by step
  (loop [seen #{s} edge #{s}] (if (empty? edge) (disj seen s) (let [n (into #{} (comp (mapcat next) (remove seen)) edge)] (recur (into seen n) n)))))
(def qs [["one tag" #(q '{:find [?p] :where [[?f :project "42"] [?f :kotobase/key ?p]]}) ]
 ["two tags" #(q '{:find [?p] :where [[?f :kind "3"] [?f :year "2024"] [?f :kotobase/key ?p]]})]
 ["name" #(q '{:find [?p] :where [[?f :kotobase/key ?p] [(includes? ?p "file-0424")]]})]
 ["links out, 1 step" #(hop 1 true A)] ["links out, 3 steps" #(hop 3 true A)]
 ["links out, all" #(disj (set (q {:find '[?k] :in '[?s] :where '[[?f :kotobase/key ?s] (reach ?f ?k)] :rules down} A)) A)]
 ["links in, 3 steps" #(hop 3 false Z)]
 ["links in, all" #(walk Z (fn [p] (q '{:find [?k] :in [?s] :where [[?f :link ?s] [?f :kotobase/key ?k]]} p)))]])
(def only (second *command-line-args*))
(doseq [[n f] qs :when (or (nil? only) (= n only))]
  (let [t (System/nanoTime) answer (doall (f)) one (ms t)]
    (if only (run! println answer)
      (let [times (loop [ts [] end (+ (System/nanoTime) 4000000000)] (if (or (= 200 (count ts)) (> (System/nanoTime) end)) ts (let [t (System/nanoTime)] (doall (f)) (recur (conj ts (ms t)) end))))
            half (sort (drop (quot (count times) 2) times))]
        (println (str n "\t" one "\t" (nth half (quot (count half) 2)) "\t" (String/join "," ^Iterable (sort answer))))))))
(shutdown-agents)
