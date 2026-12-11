(ns service
  "Serves one drive to the Finder extension. nbb -cp src macos/finder/service.cljs <drive dir> <key file> <state file>
  The key file holds the drive's 32 bytes; the state file is made if missing and keeps the port and token.
  Neither may be readable by anyone else."
  (:require [awai.graph.drive :as drive] [awai.graph.service :as service] [awai.wnfs.batch-store :as batch]
            ["node:crypto" :as crypto] ["node:fs" :as fs]))
(defn private! [file]
  (let [stat (fs/lstatSync file)]
    (when-not (and (.isFile stat) (zero? (bit-and (.-mode stat) 63))) (throw (js/Error. (str file " must be a file only its owner can read")))))
  file)
(let [[dir key-file state-file] *command-line-args*
      secret (js/Uint8Array.from (fs/readFileSync (private! key-file)))
      state (when (fs/existsSync state-file) (js/JSON.parse (fs/readFileSync (private! state-file) "utf8")))
      token (if state (.-token state) (.toString (crypto/randomBytes 32) "hex"))
      d (drive/open-drive (batch/batch-store (str dir "/blocks")) dir secret)]
  (service/start d token (if state (.-port state) 0)
                 (fn [port]
                   (when-not state (fs/writeFileSync state-file (js/JSON.stringify #js {:port port :token token}) #js {:mode 384 :flag "wx"}))
                   (println (str "serving on 127.0.0.1:" port)))))
