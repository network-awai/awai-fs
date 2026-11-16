(ns custody-readback
  (:require [awai.wnfs.custody :as custody] [awai.wnfs.blocks :as b]
            [awai.wnfs.pack :as pack] [awai.wnfs.private-node :as pn] [awai.wnfs.wire :as wire]
            [awai.owner-store :as owner] [envelope.keystore :as keys]
            ["node:path" :as path] ["node:crypto" :as crypto]))
(let [[root trusted-record owner-id] *command-line-args*
      record (owner/parse-edn (path/join root "identity.edn")) unlock (owner/secret)]
  (when-not (= owner-id (:recipient-key record)) (throw (js/Error. "wrong owner")))
  (-> (keys/open-record record unlock)
      (.then (fn [identity]
               (try
                 (let [recovered (custody/open-root (path/join root "owner") trusted-record identity)
                       packed (pack/open-pack (path/join root "ciphertext.car") (:forest recovered))]
                   (try
                     (let [forest (wire/load-forest packed (:forest recovered))
                           file (pn/resolve-node packed forest (:access recovered) ["資料" "hello.txt"])
                           hash (crypto/createHash "sha256") total (atom 0)]
                       (pn/stream-file packed forest file
                                       (fn [part] (swap! total + (count part)) (.update hash (b/u8 part))))
                       (println (js/JSON.stringify #js {:bytes @total :sha256 (.digest hash "hex")})))
                     (finally ((:close packed)))))
                 (finally (owner/wipe! identity)))))
      (.catch (fn [_] (js/console.error "custody verification failed") (set! (.-exitCode js/process) 1)))
      (.finally #(.fill unlock 0))))
