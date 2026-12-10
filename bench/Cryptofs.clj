;; Cryptomator's own engine for bench/compare.py: save VAULT DIR | restore VAULT OUT. Prints the milliseconds spent
;; after the JVM has started. Not flushed to disk, which favours Cryptomator.
(import '(java.nio.file Files Path Paths CopyOption StandardCopyOption LinkOption) '(java.nio.file.attribute FileAttribute) '(java.net URI)
        '(org.cryptomator.cryptofs CryptoFileSystemProvider CryptoFileSystemProperties)
        '(org.cryptomator.cryptolib.api MasterkeyLoader Masterkey))
(let [[op vault dir] *command-line-args*
      path #(Paths/get % (make-array String 0)) vault (path vault) dir (path dir)
      loader (reify MasterkeyLoader (loadKey [_ _] (Masterkey. (byte-array (range 64)))))
      props (-> (CryptoFileSystemProperties/cryptoFileSystemProperties) (.withKeyLoader loader) (.build))
      copy! (fn [from to] ; every regular file
              (with-open [s (Files/walk from (make-array java.nio.file.FileVisitOption 0))]
                (doseq [p (iterator-seq (.iterator s)) :when (Files/isRegularFile p (make-array LinkOption 0))]
                  (let [target (.resolve to (str (.relativize from p)))]
                    (Files/createDirectories (.getParent target) (make-array FileAttribute 0))
                    (Files/copy p target (into-array CopyOption [StandardCopyOption/REPLACE_EXISTING]))))))
      start (System/nanoTime)]
  (when-not (Files/exists vault (make-array LinkOption 0))
    (Files/createDirectories vault (make-array FileAttribute 0))
    (CryptoFileSystemProvider/initialize vault props (URI/create "test:key")))
  (with-open [fs (CryptoFileSystemProvider/newFileSystem vault props)]
    (let [root (first (.getRootDirectories fs))]
      (if (= op "save") (copy! dir root) (copy! root dir))))
  (println "ms" (/ (- (System/nanoTime) start) 1e6)))
(shutdown-agents)
