// rs-wnfs 0.3.0 for bench/compare.sh: `save STATE STORE DIR` and `restore STATE STORE OUT`.
// One file per block, not flushed to disk, which favours rs-wnfs.
use anyhow::Result; use bytes::Bytes; use std::{fs, path::PathBuf};
use wnfs::{common::{BlockStore, BlockStoreError, Cid, Storable, utils::CondSend}, private::{PrivateDirectory, PrivateNode, AccessKey, forest::{hamt::HamtForest, traits::PrivateForest}}};
use rand::SeedableRng; use rand_chacha::ChaCha12Rng;
struct Disk(PathBuf);
impl BlockStore for Disk {
  async fn get_block(&self, cid:&Cid)->Result<Bytes,BlockStoreError>{ Ok(Bytes::from(fs::read(self.0.join(cid.to_string())).map_err(|e|BlockStoreError::Custom(e.into()))?)) }
  async fn put_block_keyed(&self, cid:Cid, bytes:impl Into<Bytes>+CondSend)->Result<(),BlockStoreError>{ let p=self.0.join(cid.to_string()); if !p.exists(){ fs::write(p,bytes.into()).map_err(|e|BlockStoreError::Custom(e.into()))?; } Ok(()) }
  async fn has_block(&self, cid:&Cid)->Result<bool,BlockStoreError>{ Ok(self.0.join(cid.to_string()).exists()) }
}
fn walk(dir:&PathBuf, out:&mut Vec<PathBuf>){ for e in fs::read_dir(dir).unwrap(){ let p=e.unwrap().path(); if p.is_dir(){walk(&p,out)}else{out.push(p)} } }
#[tokio::main]
async fn main()->Result<()>{
  let a:Vec<String>=std::env::args().collect(); let store=&Disk(a[3].clone().into()); fs::create_dir_all(&store.0)?;
  let rng=&mut ChaCha12Rng::from_entropy(); let t0=chrono::DateTime::from_timestamp(0,0).unwrap();
  if a[1]=="save" {
    let root:PathBuf=a[4].clone().into(); let mut files=vec![]; walk(&root,&mut files);
    let forest=&mut HamtForest::new_rsa_2048_rc(rng);
    let dir=&mut PrivateDirectory::new_rc(&forest.empty_name(),t0,rng); let mut names=vec![];
    for f in files { let rel:Vec<String>=f.strip_prefix(&root)?.iter().map(|s|s.to_str().unwrap().into()).collect();
      dir.write(&rel,true,t0,fs::read(&f)?,forest,store,rng).await?; names.push(rel); }
    let access=PrivateNode::Dir(dir.clone()).store(forest,store,rng).await?; let cid=forest.store(store).await?;
    fs::write(&a[2],serde_json::json!({"forest":cid.to_string(),"access":access,"names":names}).to_string())?;
  } else {
    let s:serde_json::Value=serde_json::from_slice(&fs::read(&a[2])?)?;
    let forest=HamtForest::load(&s["forest"].as_str().unwrap().parse()?,store).await?; let key:AccessKey=serde_json::from_value(s["access"].clone())?;
    let mut dir=PrivateNode::load(&key,&forest,store,None).await?.as_dir()?;
    if a[1]=="update" { let mut forest=std::sync::Arc::new(forest); let forest=&mut forest; let rel:Vec<String>=a[5].split('/').map(String::from).collect();
      dir.write(&rel,true,t0,fs::read(PathBuf::from(&a[4]).join(&a[5]))?,forest,store,rng).await?; PrivateNode::Dir(dir.clone()).store(forest,store,rng).await?; forest.store(store).await?; return Ok(()); }
    let out:PathBuf=a[4].clone().into();
    for rel in s["names"].as_array().unwrap(){ let rel:Vec<String>=serde_json::from_value(rel.clone())?; let bytes=dir.read(&rel,false,&forest,store).await?;
      let mut p=out.clone(); for x in &rel {p.push(x)} fs::create_dir_all(p.parent().unwrap())?; fs::write(p,bytes)?; }
  } Ok(()) }
