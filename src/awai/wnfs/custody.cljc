(ns awai.wnfs.custody
  (:require [awai.wnfs.model :as m]
            [awai.wnfs.blocks :as b]
            [awai.wnfs.private-node :as pn]
            #?(:cljs [awai.owner-store :as owner])))

;; The canonical owner's hybrid envelope is OUTSIDE WNFS node bytes. This does
;; not introduce a second identity, unlock secret, keyring or consent broker.
#?(:cljs
   (defn seal-root! [owner-store owner-info sealed]
     (owner/seal-object!
      owner-store owner-info
      (js/Buffer.from
       (b/u8
        (b/encode #js {:schema "awai.wnfs.owner-root.v1" :forest (:forest sealed)
                      :access #js {"wnfs/share/temporal"
                                   #js {:label (b/u8 (get-in sealed [:access :label]))
                                        :temporalKey (b/u8 (get-in sealed [:access :temporal-key]))
                                        :contentCid (get-in sealed [:access :content-cid])}}}))))))
#?(:cljs
   (defn open-root [owner-store trusted-object-id identity]
     (let [record (b/decode (vec (owner/open-object owner-store trusted-object-id identity 16 262144)))
           forest (b/admit-cid (.-forest record))
           access (.-access record)]
       (when-not (and (= "awai.wnfs.owner-root.v1" (.-schema record)) (= 113 (.-code forest))
                      (= ["wnfs/share/temporal"] (vec (js/Object.keys access))))
         (m/reject :unknown-owner-root))
       (let [ref (aget access "wnfs/share/temporal") temporal (pn/bytes (.-temporalKey ref) 32)]
         {:forest forest
          :access {:label (pn/bytes (.-label ref) 32) :temporal-key temporal
                   :snapshot-key (m/snapshot-key awai.wnfs.otehon/provider temporal)
                   :content-cid (pn/raw-link (.-contentCid ref))}}))))
