(ns custody-check
  (:require [awai.wnfs.custody :as custody] [awai.wnfs.blocks :as b]
            [awai.wnfs.private-tree :as tree] [awai.wnfs.pack :as pack]
            [awai.owner-store :as owner] [envelope.keystore :as keys]
            ["node:fs" :as fs] ["node:path" :as path] ["node:crypto" :as crypto]
            ["node:child_process" :as child] ["multiformats/cid" :refer [CID]]))
(defn require-true [x] (when-not x (throw (js/Error. "custody check refused"))))
(defn readback [root object-id owner-id unlock]
  (js/Promise.
   (fn [resolve reject]
     (let [proc (child/spawn js/process.execPath
                            #js ["node_modules/nbb/cli.js" "-cp" "src:../../src:../owner-store/lib:../../.agent-output/envelope-src"
                                 "test/custody-readback.cljc" root object-id owner-id]
                            #js {:stdio #js ["ignore" "pipe" "pipe" "pipe"]})
           output (atom "") error (atom "")
           timeout (js/setTimeout #(.kill proc "SIGKILL") 30000)]
       (.on (.-stdout proc) "data" #(swap! output str (.toString % "utf8")))
       (.on (.-stderr proc) "data" #(swap! error str (.toString % "utf8")))
       (.on proc "error" (fn [e] (js/clearTimeout timeout) (reject e)))
       (.on proc "close" (fn [code signal] (js/clearTimeout timeout) (resolve {:code code :signal signal :output @output :error @error})))
       ;; Ephemeral synthetic unlock travels through fd3, never argv/env/disk/log.
       (.on (aget (.-stdio proc) 3) "error" (fn [_]))
       (.end (aget (.-stdio proc) 3) unlock)))))
(defn corrupt-pack-check [root record-id owner-id unlock]
  (let [file (path/join root "ciphertext.car") original (fs/readFileSync file)
        changed (js/Buffer.from original)]
    (aset changed (dec (.-length changed)) (bit-xor 1 (aget changed (dec (.-length changed)))))
    (fs/writeFileSync file changed)
    (-> (readback root record-id owner-id unlock)
        (.then (fn [result]
                 (require-true (and (= 1 (:code result)) (nil? (:signal result))))
                 (require-true (empty? (:output result)))))
        (.finally #(fs/writeFileSync file original)))))
(let [[root] *command-line-args*
      fixture (js->clj (js/JSON.parse (fs/readFileSync "test/corpus/ratchets-rust.json" "utf8")) :keywordize-keys true)
      _ (fs/mkdirSync root #js {:mode 448})
      _ (fs/mkdirSync (path/join root "owner") #js {:mode 448})
      _ (fs/mkdirSync (path/join root "owner" "objects") #js {:mode 448})
      store (b/disk-store (path/join root "blocks")) data (vec (repeat (+ 262104 17) 77))
      expected (.digest (.update (crypto/createHash "sha256") (b/u8 data)) "hex")
      sealed (tree/seal-tree store (:setup fixture) {["資料" "hello.txt"] (tree/byte-source data)} 0)
      car (path/join root "ciphertext.car") unlock (crypto/randomBytes 32)]
  (pack/write-pack! store (mapv #(.parse CID %) (fs/readdirSync (path/join root "blocks"))) (:forest sealed) car)
  (-> (keys/generate-identity)
      (.then
       (fn [identity]
         (-> (keys/seal-record identity unlock)
             (.then
              (fn [record]
                (owner/write-new (path/join root "identity.edn") (js/Buffer.from (pr-str record) "utf8"))
                (let [record-id (custody/seal-root! (path/join root "owner") identity sealed)]
                  (fs/rmSync (path/join root "blocks") #js {:recursive true})
                  (-> (readback root record-id (:recipient-key record) unlock)
                      (.then
                       (fn [result]
                         (require-true (= 0 (:code result)))
                         (let [out (js/JSON.parse (:output result))]
                           (require-true (and (= (count data) (.-bytes out)) (= expected (.-sha256 out)))))
                         (readback root record-id (:recipient-key record) (crypto/randomBytes 32))))
                      (.then (fn [denied]
                               (require-true (and (= 1 (:code denied)) (nil? (:signal denied))))
                               (require-true (empty? (:output denied)))
                               (corrupt-pack-check root record-id (:recipient-key record) unlock)))))))
             (.then (fn [_] (println "fresh process + sealed identity + canonical hybrid root + ciphertext CAR + no loose cache: PASS; wrong unlock and corrupt pack refused")))
             (.finally #(owner/wipe! identity)))))
      (.catch (fn [_] (js/console.error "custody integration failed") (set! (.-exitCode js/process) 1)))
      (.finally #(.fill unlock 0))))
