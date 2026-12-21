(ns awai.graph.tree
  "awai-graph-v1 B+ tree from path to entry. Nodes are immutable; an edit returns a new root ref.
  An entry is the JS array [path size mtime mode content] that is stored."
  (:require [awai.wnfs.model :as m]
            [awai.graph.object :as o]))

#?(:cljs
   (do
     (def max-items 64)
     (def ^:private fill 48)
     (def ^:private max-depth 12)
     (def ^:private max-cached-nodes 4096)

     (defn admit-path [path]
       (when-not (and (string? path) (<= 1 (.-length path) 1024) (.isWellFormed path)
                      (not (re-find #"\u0000|(^|/)\.{0,2}(/|$)" path)))
         (m/reject :invalid-path))
       path)

     (defn- refs? [value most]
       (and (array? value) (<= 1 (.-length value) most)
            (every? #(and (m/u8? %) (= o/ref-size (.-length %))) value)))
     (defn- admit-entry [entry]
       (when-not (and (array? entry) (or (= 5 (.-length entry)) (= 6 (.-length entry)))) (m/reject :invalid-entry))
       (let [size (aget entry 1) content (aget entry 4) kind (if (= 6 (.-length entry)) (aget entry 5) 0)]
         (admit-path (aget entry 0))
         (when-not (and (m/bounded-int? size) (m/bounded-int? (aget entry 2)) (m/bounded-int? (aget entry 3))
                        (case kind
                          0 (if (m/u8? content)
                              (= size (.-length content))
                              (and (array? content) (= 2 (.-length content)) (pos? size)
                                   (case (aget content 0)
                                     0 (and (refs? (aget content 1) 8)
                                            (= (.-length (aget content 1)) (js/Math.ceil (/ size m/max-plaintext-block))))
                                     1 (refs? (aget content 1) 2000)
                                     false)))
                          1 (and (string? content) (pos? size) (<= size 1024)
                                 (not (re-find #"\u0000" content))
                                 (= size (js/Buffer.byteLength content "utf8")))
                          2 (and (= 0 size) (or (m/u8? content) (= "" content) (nil? content)))
                          false))
           (m/reject :invalid-entry))
         entry))
     (defn entry-kind [entry] (if (and (array? entry) (= 6 (.-length entry))) (aget entry 5) 0))
     (defn symlink-entry? [entry] (= 1 (entry-kind entry)))
     (defn whiteout-entry? [entry] (= 2 (entry-kind entry)))
     (defn whiteout-entry [path] #js [path 0 0 0 (js/Uint8Array. 0) 2])
     (defn admit-symlink-target [target]
       (when-not (and (string? target) (pos? (.-length target)) (not (re-find #"\u0000" target))
                      (<= (js/Buffer.byteLength target "utf8") 1024))
         (m/reject :invalid-symlink-target))
       target)
     (defn- admit-child [child]
       (when-not (and (array? child) (= 2 (.-length child))) (m/reject :invalid-node))
       (admit-path (aget child 0))
       (o/admit-ref (aget child 1))
       child)

     (defn- remember! [nodes ref node]
       (when (>= (count @nodes) max-cached-nodes) (reset! nodes {}))
       (swap! nodes assoc (.toString (js/Buffer.from ref) "latin1") node)
       node)
     (defn- load-node
       "{:leaf? :items}: items are checked once, then remembered by ref."
       [{:keys [nodes] :as ctx} ref]
       (let [k (.toString (js/Buffer.from (o/admit-ref ref)) "latin1")]
         (or (get @nodes k)
             (let [value (o/decode (o/fetch ctx "node" ref))]
               (when-not (and (array? value) (= 2 (.-length value)) (array? (aget value 1))
                              (<= 1 (.-length (aget value 1)) max-items))
                 (m/reject :invalid-node))
               (let [leaf? (case (aget value 0) 0 true 1 false (m/reject :invalid-node))
                     items (mapv (if leaf? admit-entry admit-child) (aget value 1))
                     node {:leaf? leaf? :items items}]
                 (dotimes [i (dec (count items))]
                   (when-not (neg? (compare (aget (nth items i) 0) (aget (nth items (inc i)) 0))) (m/reject :unordered-node)))
                 (remember! nodes ref node))))))
     (defn- load-child
       "A node whose paths must lie in [low, high)."
       [ctx ref low high depth]
       (when (> depth max-depth) (m/reject :tree-depth))
       (let [node (load-node ctx ref)]
         (when-not (and (or (nil? low) (<= (compare low (aget (first (:items node)) 0)) 0))
                        (or (nil? high) (neg? (compare (aget (peek (:items node)) 0) high))))
           (m/reject :node-out-of-range))
         node))

     (defn- store-nodes!
       "Writes items as one or more nodes; returns [[first-path ref] ...] as JS pairs."
       [ctx leaf? items]
       (mapv (fn [part]
               (let [part (vec part)
                     ref (o/put! ctx "node" (o/encode #js [(if leaf? 0 1) (into-array part)]))]
                 (remember! (:nodes ctx) ref {:leaf? leaf? :items part})
                 #js [(aget (first part) 0) ref]))
             (cond (empty? items) []
                   (<= (count items) max-items) [items]
                   :else (partition-all fill items))))

     (defn- child-index
       "The child whose range holds `path`; paths before the first child belong to it."
       [items path]
       (loop [low 0 high (dec (count items))]
         (if (>= low high)
           low
           (let [mid (quot (+ low high 1) 2)]
             (if (pos? (compare (aget (nth items mid) 0) path)) (recur low (dec mid)) (recur mid high))))))

     (defn- edit-node
       "Applies sorted [path entry-or-nil] edits below `ref`; returns the replacement [first-path ref] pairs."
       [ctx ref edits low high depth]
       (let [{:keys [leaf? items]} (load-child ctx ref low high depth)]
         (if leaf?
           (let [merged (reduce (fn [acc [path entry]] (if entry (assoc acc path entry) (dissoc acc path)))
                                (into (sorted-map) (map (fn [e] [(aget e 0) e])) items) edits)]
             (store-nodes! ctx true (vec (vals merged))))
           (let [by-child (group-by #(child-index items (first %)) edits)]
             (store-nodes!
              ctx false
              (vec (mapcat (fn [i child]
                             (if-let [mine (get by-child i)]
                               (edit-node ctx (aget child 1) mine (aget child 0)
                                          (if (< (inc i) (count items)) (aget (nth items (inc i)) 0) high) (inc depth))
                               [child]))
                           (range) items)))))))

     (defn edit
       "New root ref (nil when empty) after `edits`: a sorted map of path to entry, or to nil to remove it."
       [ctx root edits]
       (let [edits (vec edits)
             pairs (if root
                     (edit-node ctx root edits nil nil 0)
                     (store-nodes! ctx true (vec (keep second edits))))]
         (loop [pairs pairs]
           (case (count pairs)
             0 nil
             ;; A removal can leave inner nodes with a single child; drop them from the top.
             1 (loop [ref (aget (first pairs) 1)]
                 (let [{:keys [leaf? items]} (load-node ctx ref)]
                   (if (and (not leaf?) (= 1 (count items))) (recur (aget (first items) 1)) ref)))
             (recur (store-nodes! ctx false pairs))))))

     (defn lookup [ctx root path]
       (loop [ref root low nil high nil depth 0]
         (when ref
           (let [{:keys [leaf? items]} (load-child ctx ref low high depth)
                 i (child-index items path) item (nth items i)]
             (if leaf?
               (when (= path (aget item 0)) item)
               (recur (aget item 1) (aget item 0) (if (< (inc i) (count items)) (aget (nth items (inc i)) 0) high) (inc depth)))))))

     (defn entries
       "Lazy ordered entries whose path is at or after `from`."
       ([ctx root from] (if root (entries ctx root from nil nil 0) ()))
       ([ctx ref from low high depth]
        (let [{:keys [leaf? items]} (load-child ctx ref low high depth)]
          (if leaf?
            (drop-while #(neg? (compare (aget % 0) from)) items)
            (letfn [(walk [i]
                      (lazy-seq
                       (when (< i (count items))
                         (concat (entries ctx (aget (nth items i) 1) from (aget (nth items i) 0)
                                          (if (< (inc i) (count items)) (aget (nth items (inc i)) 0) high) (inc depth))
                                 (walk (inc i))))))]
              (walk (child-index items from)))))))
     (defn walk-nodes
       "Calls (visit-node ref) for each node, parents first, and descends only where it returns true;
  (visit-entry entry) for each entry below those."
       ([ctx root visit-node visit-entry] (when root (walk-nodes ctx root visit-node visit-entry nil nil 0)))
       ([ctx ref visit-node visit-entry low high depth]
        (when (visit-node ref)
          (let [{:keys [leaf? items]} (load-child ctx ref low high depth)]
            (doseq [[item following] (map vector items (concat (rest items) [nil]))]
              (if leaf?
                (visit-entry item)
                (walk-nodes ctx (aget item 1) visit-node visit-entry (aget item 0)
                            (if following (aget following 0) high) (inc depth))))))))))
