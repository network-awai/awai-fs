(ns profile-timer
  "AWAI-4395: self-time counters, and node:fs wrappers. profile.cljs must require this namespace before any product
  namespace: nbb resolves `fs/fsyncSync` when it loads the calling code, so later patches are not seen.")

(def now #(js/Number (js/process.hrtime.bigint)))
;; Self time per category. `stack` holds the categories in progress; `mark` is the last switch time.
(def self #js {}) (def calls #js {}) (def stack #js ["other"]) (def state #js {:mark (now)})
(defn charge! [] (let [t (now) c (aget stack (dec (.-length stack)))]
                   (aset self c (+ (or (aget self c) 0) (- t (.-mark state)))) (set! (.-mark state) t)))
(defn timed [cat f]
  (fn [& args]
    (charge!) (.push stack cat) (aset calls cat (inc (or (aget calls cat) 0)))
    (try (apply f args) (finally (charge!) (.pop stack)))))

(def node-fs (js/process.getBuiltinModule "fs"))
(defn patch-fs! []
  (doseq [[cat names] {"fsync" ["fsyncSync" "fdatasyncSync"]
                       "file-io" ["openSync" "closeSync" "readSync" "writeSync" "writeFileSync" "linkSync" "unlinkSync"]}
          name names]
    (aset node-fs name (timed cat (aget node-fs name))))
  (.syncBuiltinESMExports (js/process.getBuiltinModule "module")))

(patch-fs!)
