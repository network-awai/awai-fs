(ns graph-rust
  "Reads what rust/app-store sealed with the CLJC implementation. Started by host/rust-parity.test.mts."
  (:require [awai.graph.drive :as drive]
            ["multiformats/bases/base16" :refer [base16]]
            ["node:crypto" :as crypto]
            ["node:fs" :as fs]
            ["node:path" :as path]))

(let [[root secret] (take-last 2 (js->clj js/process.argv))
      name-of (fn [cid] (subs (.toString cid base16) 1))
      store {:get-u8 (fn [cid] (fs/readFileSync (path/join root "blocks" (name-of cid))))
             :put (fn [_ _] (throw (js/Error. "read only")))}
      d (drive/open-drive store (path/join root "heads") (js/Uint8Array.from (js/Buffer.from secret "hex")))
      head (drive/head d)
      hash (crypto/createHash "sha256")
      files (vec (drive/files d head))]
  (drive/read-file d head "memo/journal.json" #(.update hash %))
  (println (js/JSON.stringify (clj->js {:sequence (:sequence head) :files (mapv :path files) :size (:size (first files)) :sha256 (.digest hash "hex")}))))
