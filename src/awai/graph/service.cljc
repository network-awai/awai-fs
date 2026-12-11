(ns awai.graph.service
  "Read-only view of one drive for a program on the same Mac (AWAI-4402): POST / with a JSON body, on 127.0.0.1 only.

    {op: head}                       -> {sequence}
    {op: item, path}                 -> {sequence, item}                  item is null if there is none
    {op: list, path, from?}          -> {sequence, items, next}           at most `page` items; `next` is the from for the rest
    {op: changes, since}             -> {sequence, updated, removed}      or {sequence, expired: true}
    {op: read, path, version}        -> the file's bytes                  409 if the file is no longer that version

  Every request needs the bearer token. Keys stay here: the other program sees only names and contents. A file that
  fails to verify part way ends the connection before its stated length, so the reader cannot take it for whole."
  (:require [clojure.string :as str]
            [awai.wnfs.model :as m]
            [awai.graph.drive :as drive]
            #?(:cljs ["node:crypto" :as crypto])
            #?(:cljs ["node:http" :as http])))

#?(:cljs
   (do
     (def page 500)
     (def ^:private history 200) ; commits to look back through for changes
     (def ^:private max-body 16384)

     (defn- same-text? [a b]
       (let [digest #(.digest (.update (crypto/createHash "sha256") %))] (crypto/timingSafeEqual (digest (str a)) (digest (str b)))))
     (defn- text-of [v] (if (string? v) v (m/reject :invalid-request)))

     (defn answer
       "The value for a request (a JS object) other than read."
       [d ^js request]
       (let [head (drive/head d) sequence (or (:sequence head) 0) reply #(assoc % :sequence sequence)]
         (case (aget request "op")
           "head" (reply {})
           "item" (reply {:item (drive/item d head (text-of (aget request "path")))})
           "list" (let [from (aget request "from")
                        items (vec (take (inc page) (drive/children d head (text-of (aget request "path")) (if (some? from) (text-of from) ""))))]
                    (reply {:items (subvec items 0 (min page (count items)))
                            :next (when (> (count items) page) (drive/after (nth items (dec page))))}))
           "changes" (let [since (aget request "since")]
                       (when-not (m/bounded-int? since) (m/reject :invalid-request))
                       (reply (if (= since sequence) {:updated [] :removed []}
                                  (or (when (and head (< since sequence)) (drive/changes d head since history)) {:expired true}))))
           (m/reject :invalid-request))))

     (defn- send-json [^js response status value]
       (.writeHead response status #js {"content-type" "application/json"})
       (.end response (js/JSON.stringify (clj->js value))))
     (defn- send-file [d ^js request ^js response]
       (let [head (drive/head d) path (text-of (aget request "path")) item (drive/item d head path)]
         (cond
           (or (nil? item) (:dir? item)) (send-json response 404 {:error "missing-path"})
           (not= (:version item) (aget request "version")) (send-json response 409 {:error "changed"})
           :else (do (.writeHead response 200 #js {"content-type" "application/octet-stream" "content-length" (:size item)})
                     ;; A part may be a view of memory that is about to be reused.
                     (drive/read-file d head path #(.write response (js/Buffer.from %)))
                     (.end response)))))
     (defn- respond [d body ^js response]
       (try
         (let [request (js/JSON.parse body)]
           (when-not (object? request) (m/reject :invalid-request))
           (if (= "read" (aget request "op")) (send-file d request response) (send-json response 200 (answer d request))))
         (catch :default e
           (if (.-headersSent response)
             (.destroy response)
             (let [invalid? (or (#{:invalid-request :invalid-path} (:code (ex-data e))) (instance? js/SyntaxError e))]
               (send-json response (if invalid? 400 500) {:error (name (or (:code (ex-data e)) (if invalid? :invalid-request :failed)))}))))))

     (defn start
       "Serves `d` on 127.0.0.1:`port` (0 for any); calls (ready port). Returns the server, to `.close`."
       [d token port ready]
       (when-not (and (string? token) (<= 32 (.-length token))) (m/reject :weak-token))
       (let [server (http/createServer
                     (fn [^js request ^js response]
                       (let [headers (.-headers request) own (str "127.0.0.1:" (.-port (.address (aget (.-socket request) "server"))))]
                         (cond
                           ;; A web page can reach this port too, so its requests are refused even before the token.
                           (or (not= "POST" (.-method request)) (not= "/" (.-url request)) (aget headers "origin") (not= own (aget headers "host")))
                           (do (.resume request) (send-json response 400 {:error "invalid-request"}))
                           (not (same-text? (str "Bearer " token) (aget headers "authorization")))
                           (do (.resume request) (send-json response 401 {:error "unauthorized"}))
                           :else
                           (let [parts (volatile! []) size (volatile! 0)]
                             (.on request "data" (fn [^js part]
                                                   (vswap! size + (.-length part))
                                                   (if (> @size max-body) (.destroy request) (vswap! parts conj part))))
                             (.on request "end" #(respond d (.toString (js/Buffer.concat (into-array @parts))) response)))))))]
         (.listen server port "127.0.0.1" #(ready (.-port (.address server))))
         server))))
