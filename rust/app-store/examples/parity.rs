//! Used by host/rust-parity.test.mts: writes or reads a volume so that the reference host can compare.
//! Synthetic key and content only.
use awai_app_store::{Host, RecoveryKey, Remote, Store, Transport};
use awai_disk_host::{handle, Caller, Options, Service};
use std::path::Path;

const APP: &str = "network.awai.memo";
struct Direct(Service);
impl Transport for Direct {
    fn call(&mut self, request: &str, bytes: &[u8]) -> Result<(String, Vec<u8>), String> {
        Ok(handle(&mut self.0, &Caller { app: APP, signer: "test", quota: 1 << 30 }, request, bytes))
    }
}
fn main() {
    let args: Vec<String> = std::env::args().collect();
    let (mode, root) = (args[1].as_str(), Path::new(&args[2]));
    let mut o = Options::new(&root.join("host"), 0);
    o.fs_type = Some("ext4".into());
    let service = Service::open(o).unwrap();
    let client = service.register(APP, &format!("{APP}\ntest"), 1 << 30).unwrap().id;
    let mut host = Remote(Direct(service));
    let key = RecoveryKey::from_bytes(&[7; 32]).unwrap();
    let (mut store, data, _) = Store::open(&mut host, APP, "memo/journal.json", key, &root.join("seen")).unwrap();
    if mode == "read" {
        assert_eq!(host.0 .0.status().unwrap().0.name(), "ok");
        println!("{}", data.unwrap().len());
        return;
    }
    // Enough saves for a repack, a chunk list (more than 8 chunks) and groups left in the WAL.
    for i in 1..=7u32 {
        let text: String = (0..if i == 7 { 400_000 } else { 200 }).map(|n| format!("{n}あ")).collect();
        store.save(&mut host, format!("{i}{text}").as_bytes(), i as u64).unwrap();
    }
    let head = host.head().unwrap().unwrap();
    let blocks = root.join("blocks");
    std::fs::create_dir_all(&blocks).unwrap();
    for cid in head.closure.iter().chain(&host.members().unwrap()) {
        std::fs::write(blocks.join(cid), host.get(cid).unwrap()).unwrap();
    }
    std::fs::create_dir_all(root.join("heads")).unwrap();
    std::fs::write(root.join("heads").join(format!("head-{:08}", head.epoch)), host.get(&head.root).unwrap()).unwrap();
    println!("{}", serde_json::json!({ "client": client, "root": head.root, "epoch": head.epoch, "closure": head.closure, "members": host.members().unwrap(), "graphSecret": store.graph_secret_for_parity() }));
}
