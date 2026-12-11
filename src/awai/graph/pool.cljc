(ns awai.graph.pool
  "Seals and opens file chunks on several threads, without changing a byte that is stored (AWAI-4400).

  The caller stays synchronous: it copies a job into shared memory, and later blocks until that job is done. Results
  come back in job order. `spawn` starts one thread given its workerData and must end up calling `work!` there; how a
  thread loads this code depends on how the program was built, so the program supplies it."
  (:require [awai.wnfs.model :as m]
            [awai.graph.object :as o]
            #?(:cljs ["node:crypto" :as crypto])
            #?(:cljs ["node:fs" :as fs])))

#?(:cljs
   (do
     ;; A slot is four Int32s (state, operation, length, file size) and two byte areas: input, then output.
     (def ^:private idle 0) (def ^:private requested 1) (def ^:private done 2) (def ^:private failed 3)
     (def ^:private seal-op 0) (def ^:private open-op 1) (def ^:private seal-file-op 2)
     (def ^:private area (+ 262144 128))
     (def ^:private depth 16) ; slots per thread, so a thread has its next jobs ready
     (def default-timeout-ms 60000) ; for one job

     (defn- views [data slot]
       [(js/Buffer.from data (* 2 slot area) area) (js/Buffer.from data (* area (inc (* 2 slot))) area)])
     (defn- state-at [slot] (* 4 slot))

     (defn- read-file!
       "Puts the whole file in `into`. The file must have `size` bytes."
       [file into size]
       (let [fd (try (fs/openSync file (bit-or (.-O_RDONLY fs/constants) (.-O_NOFOLLOW fs/constants) (.-O_NONBLOCK fs/constants)))
                     (catch :default _ (m/reject :source-unreadable)))]
         (try
           (let [stat (fs/fstatSync fd)]
             (when-not (.isFile stat) (m/reject :invalid-source-file))
             (when-not (= size (.-size stat)) (m/reject :source-changed))
             (loop [n 0]
               (when (< n size)
                 (let [got (fs/readSync fd into n (- size n) n)]
                   (when (zero? got) (m/reject :source-changed))
                   (recur (+ n got))))))
           (finally (fs/closeSync fd)))))
     (defn- run-op
       "Returns the length written to `out`. Input is data to seal, the name of a file of `size` bytes to seal, or a ref
  followed by an object to open."
       [chunk op in length size out]
       (let [in (if (= op seal-file-op)
                  (let [file (.toString in "utf8" 0 length)] (read-file! file in size) (.subarray in 0 size))
                  (.subarray in 0 length))]
         (if (not= op open-op)
           (let [{:keys [object key]} (o/seal-object chunk (o/chunk-payload in))]
             (.copy (.digest (.update (crypto/createHash "sha256") object)) out 0)
             (.copy key out 32)
             (.copy object out 64)
             (+ 64 (.-length object)))
           (let [object (.subarray in 64)]
             (when-not (zero? (.compare js/Buffer (.digest (.update (crypto/createHash "sha256") object)) (.subarray in 0 32)))
               (m/reject :cid-mismatch))
             (let [data (o/chunk-data (o/open-object chunk (.subarray in 32 64) object))]
               (.copy data out 0)
               (.-length data))))))

     (defn work!
       "Runs one thread. Never returns: the thread ends with the process, or when the pool is closed."
       [^js worker-data]
       (let [control (js/Int32Array. (.-control worker-data)) data (.-data worker-data)
             threads (.-threads worker-data)
             chunk {:key (js/Buffer.from (.-key worker-data)) :aad (js/Buffer.from (.-aad worker-data))}
             areas (mapv #(views data (+ (.-index worker-data) (* threads %))) (range depth))]
         (loop [turn 0]
           (let [at (state-at (+ (.-index worker-data) (* threads turn)))
                 state (js/Atomics.load control at)]
             (if (= state requested)
               (let [[in out] (nth areas turn)
                     result (try [done (run-op chunk (aget control (+ at 1)) in (aget control (+ at 2)) (aget control (+ at 3)) out)]
                                 (catch :default e [failed (.write out (name (or (:code (ex-data e)) :worker-failed)))]))]
                 (aset control (+ at 2) (second result))
                 (js/Atomics.store control at (first result))
                 (js/Atomics.notify control at)
                 (recur (mod (inc turn) depth)))
               (do (js/Atomics.wait control at state)
                   (recur turn)))))))

     (defn start [{:keys [kinds]} spawn threads timeout-ms]
       (when-not (<= 1 threads 64) (m/reject :invalid-thread-count))
       (let [slots (* depth threads)
             control (js/SharedArrayBuffer. (* 16 slots)) data (js/SharedArrayBuffer. (* 2 area slots))
             {:keys [key aad]} (get kinds "chunk")]
         {:control (js/Int32Array. control) :slots slots :areas (mapv #(views data %) (range slots))
          :next (atom 0) :busy (atom false) :status (atom :open) :timeout-ms timeout-ms
          :threads (mapv (fn [i]
                           (doto (spawn #js {:control control :data data :index i :threads threads
                                             :key (js/Uint8Array.from key) :aad (js/Uint8Array.from aad)})
                             (.unref)))
                         (range threads))}))
     (defn close! [{:keys [threads status]}]
       (reset! status :closed)
       (doseq [^js thread threads] (.terminate thread)))

     (defn- open-jobs
       "Takes jobs one at a time: (push! fill!) starts one, where (fill! in) writes its input and returns [operation length
  file-size]. (take! i out) gets the results in order; `out` is reused after it returns. (drain!) waits for all so far,
  and (close!) must end it. A pool does one such run at a time."
       [{:keys [^js control slots areas next status busy timeout-ms]} take!]
       (when-not (= :open @status) (m/reject :closed-pool))
       (when-not (compare-and-set! busy false true) (m/reject :busy-pool))
       (let [first-slot @next
             slot-of #(mod (+ first-slot %) slots)
             wait! (fn [i]
                     (let [at (state-at (slot-of i))]
                       (loop []
                         (when (= requested (js/Atomics.load control at))
                           (when (= "timed-out" (js/Atomics.wait control at requested timeout-ms))
                             (reset! status :failed)
                             (m/reject :worker-timeout))
                           (recur)))
                       (let [state (js/Atomics.load control at)
                             out (.subarray (second (nth areas (slot-of i))) 0 (aget control (+ at 2)))]
                         (js/Atomics.store control at idle)
                         [state out])))
             submitted (atom 0) taken (atom 0) open? (atom true)
             take-one! (fn []
                         (let [i @taken [state out] (wait! i)]
                           (swap! taken inc)
                           (when (= state failed) (m/reject (keyword (.toString out))))
                           (take! i out)))]
         {:push! (fn [fill!]
                   (when-not @open? (m/reject :closed-pool))
                   (when (= slots (- @submitted @taken)) (take-one!))
                   (let [slot (slot-of @submitted) at (state-at slot)
                         [op length size] (fill! (first (nth areas slot)))]
                     (aset control (+ at 1) op)
                     (aset control (+ at 2) length)
                     (aset control (+ at 3) size)
                     (js/Atomics.store control at requested)
                     (js/Atomics.notify control at)
                     (swap! submitted inc)))
          :drain! (fn [] (loop [] (when (< @taken @submitted) (take-one!) (recur))))
          :close! (fn []
                    (when (compare-and-set! open? true false)
                      ;; Leave every slot idle, and the next job on the slot its thread expects.
                      (try (doseq [i (range @taken @submitted) :when (= :open @status)] (wait! i))
                           (finally (swap! next + @submitted) (reset! busy false)))))}))

     (defn sealer
       "Stores chunks as they come: (put! data) with a chunk's bytes, or {:file :size} for a thread to read. (finish!) gives
  the refs of all of them, in order. (close!) must follow, even after a failure."
       [pool {:keys [store]}]
       (let [refs (volatile! (transient []))
             {:keys [push! drain! close!]}
             (open-jobs pool (fn [_ ^js out]
                               (let [ref (js/Buffer.from (.subarray out 0 64)) object (.subarray out 64)]
                                 (if-let [put (:put-raw-hashed store)]
                                   (put (.subarray ref 0 32) object #(o/ref-cid ref))
                                   ((:put store) 85 object))
                                 (vswap! refs conj! ref))))]
         {:put! (fn [data]
                  (push! (fn [^js in]
                           (if-let [file (:file data)]
                             (do (when-not (<= 1 (js/Buffer.byteLength file) area) (m/reject :file-source-bound))
                                 (when-not (<= 1 (:size data) m/max-plaintext-block) (m/reject :chunk-bound))
                                 [seal-file-op (.write in file) (:size data)])
                             (do (o/admit-chunk data) (.set in data) [seal-op (.-length data) 0])))))
          :finish! (fn [] (drain!) (persistent! @refs))
          :close! close!}))
     (defn put-chunks!
       "Stores n chunks; (chunk i) gives chunk i as `sealer` takes it. Returns their refs."
       [pool ctx n chunk]
       (let [{:keys [put! finish! close!]} (sealer pool ctx)]
         (try (dotimes [i n] (put! (chunk i))) (finish!) (finally (close!)))))

     (defn fetch-chunks
       "Calls (consume bytes) with each chunk in order, after it verifies."
       [pool {:keys [store]} refs consume]
       (let [read (or (:get-unverified store) (:get-u8 store))
             {:keys [push! drain! close!]} (open-jobs pool (fn [_ out] (consume (js/Buffer.from out))))]
         (try
           (doseq [ref refs]
             (push! (fn [^js in]
                      (let [object (read (o/ref-cid ref))]
                        (when (> (.-length object) 262144) (m/reject :object-bound))
                        (.set in ref)
                        (.set in object 64)
                        [open-op (+ 64 (.-length object)) 0]))))
           (drain!)
           (finally (close!)))))))
