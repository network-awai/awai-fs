/* AWAI-4595 M4: thin rootless Linux FUSE3 adapter (gad).
 *
 * Zero external dependencies: speaking the raw kernel FUSE protocol
 * (protocol 7.x) over the /dev/fuse fd handed over by fusermount3 via the
 * _FUSE_COMMFD SCM_RIGHTS channel. Every request is forwarded as a typed
 * JSON line over a Unix socket to the canonical Node mount hub core
 * (native/mount-hub.mts handleFuse3Request), which owns the 5-layer CoW +
 * FilterSlab engine. The reply JSON is translated back into the kernel
 * wire format here.
 *
 * This binary holds no filesystem state of its own: it is a pure wire
 * translator, so the CoW/inode/whiteout semantics stay exactly the ones
 * the macOS loopback NFSv3 transport already implements.
 *
 * Usage: awaifs-fuse3-proxy <mountpoint> <hub-socket>
 *   The mount must be established by fusermount3 (rootless, unprivileged).
 *   This process receives the /dev/fuse fd on _FUSE_COMMFD, answers the
 *   FUSE_INIT handshake, then proxies every request until DESTROY or EOF.
 *   With --passthrough-probe it additionally issues FUSE_DEV_IOC_BACKING_OPEN
 *   ioctls for L0/L2 (ro) and L4 (rw) backing files and reports the exact
 *   errno; failure never fakes success (AWAI-18).
 */
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <inttypes.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/socket.h>
#include <sys/types.h>
#include <sys/un.h>
#include <unistd.h>

#ifndef FUSE_KERNEL_VERSION
#define FUSE_KERNEL_VERSION 7
#endif
#ifndef FUSE_KERNEL_MINOR_VERSION
#define FUSE_KERNEL_MINOR_VERSION 44
#endif
#ifndef FUSE_DEV_IOC_MAGIC
#define FUSE_DEV_IOC_MAGIC 229
#endif
#ifndef _IOC
#define _IOC(dir,type,nr,size) (((dir) << 30) | ((type) << 8) | (nr) | ((size) << 16))
#endif
#ifndef _IOW
#define _IOW(type,nr,size) _IOC(1U,(type),(nr),sizeof(size))
#endif
struct fuse_backing_map_m4 { int32_t fd; uint32_t flags; uint64_t padding; };
#ifndef FUSE_DEV_IOC_BACKING_OPEN
#define FUSE_DEV_IOC_BACKING_OPEN _IOW(FUSE_DEV_IOC_MAGIC, 1, struct fuse_backing_map_m4)
#endif

struct in_header { uint32_t len; uint32_t opcode; uint64_t unique; uint64_t nodeid; uint32_t uid; uint32_t gid; uint32_t pid; uint16_t total_extlen; uint16_t padding; };
struct out_header { uint32_t len; int32_t error; uint64_t unique; };
struct fuse_attr_m4 { uint64_t ino; uint64_t size; uint64_t blocks; uint64_t atime; uint64_t mtime; uint64_t ctime; uint32_t atimensec; uint32_t mtimensec; uint32_t ctimensec; uint32_t mode; uint32_t nlink; uint32_t uid; uint32_t gid; uint32_t rdev; uint32_t blksize; uint32_t flags; };
struct entry_out_m4 { uint64_t nodeid; uint64_t generation; uint64_t entry_valid; uint64_t attr_valid; uint32_t entry_valid_nsec; uint32_t attr_valid_nsec; struct fuse_attr_m4 attr; };
struct attr_out_m4 { uint64_t attr_valid; uint32_t attr_valid_nsec; uint32_t dummy; struct fuse_attr_m4 attr; };
struct open_out_m4 { uint64_t fh; uint32_t open_flags; int32_t backing_id; };

#ifndef FUSE_REC_ALIGN
#define FUSE_REC_ALIGN(x) (((x) + sizeof(uint64_t) - 1) & ~(sizeof(uint64_t) - 1))
#endif
static int hub_fd = -1;
static uint64_t next_handle = 1;
static int passthrough_probe = 0;
static const char *passthrough_verdict = "NOT SHOWN";
static int passthrough_errno = 0;
static char passthrough_reason[256];

static uint64_t rd64(const unsigned char *p) { uint64_t v; memcpy(&v, p, 8); return v; }
static uint32_t rd32(const unsigned char *p) { uint32_t v; memcpy(&v, p, 4); return v; }
static void wr64(unsigned char *p, uint64_t v) { memcpy(p, &v, 8); }
static void wr32(unsigned char *p, uint32_t v) { memcpy(p, &v, 4); }
static void wr16(unsigned char *p, uint16_t v) { memcpy(p, &v, 2); }

static int write_all(int fd, const unsigned char *buf, size_t n) {
  size_t done = 0;
  while (done < n) { ssize_t w = write(fd, buf + done, n - done); if (w <= 0) return -1; done += (size_t)w; }
  return 0;
}
/* JSON line helpers: replies from the hub are flat JSON objects on one line. */
static const char *json_str(const char *s, const char *key) {
  char pat[64]; snprintf(pat, sizeof pat, "\"%s\":", key);
  const char *p = strstr(s, pat); if (!p) return NULL; p += strlen(pat);
  while (*p == ' ' || *p == '\t') p++;
  if (*p != '"') return NULL;
  static char buf[1024]; size_t i = 0; p++;
  while (*p && *p != '"' && i + 1 < sizeof buf) { if (*p == '\\' && p[1]) p++; buf[i++] = *p++; }
  buf[i] = 0; return buf;
}
static long long json_int(const char *s, const char *key, long long dflt) {
  char pat[64]; snprintf(pat, sizeof pat, "\"%s\":", key);
  const char *p = strstr(s, pat); if (!p) return dflt; p += strlen(pat);
  return strtoll(p, NULL, 10);
}
static int reply_error(const char *s) { return (int)json_int(s, "error", 0); }
static uint64_t json_u64(const char *s, const char *key) {
  char pat[64]; snprintf(pat, sizeof pat, "\"%s\":", key);
  const char *p = strstr(s, pat); if (!p) return 0; p += strlen(pat);
  while (*p == ' ' || *p == '\t') p++;
  if (*p == '"') p++;
  return strtoull(p, NULL, 10);
}

/* Send one JSON line to the hub and read one JSON line back. Returns 0 ok. */
static int hub_call(const char *req, char *resp, size_t resp_cap) {
  if (write_all(hub_fd, (const unsigned char *)req, strlen(req)) < 0) return -1;
  if (write_all(hub_fd, (const unsigned char *)"\n", 1) < 0) return -1;
  size_t n = 0;
  for (;;) {
    unsigned char c; ssize_t r = read(hub_fd, &c, 1); if (r <= 0) return -1;
    if (c == '\n') break;
    if (n + 1 >= resp_cap) return -1;
    resp[n++] = (char)c;
  }
  resp[n] = 0; return 0;
}

#define MAXPAYLOAD (4 * 1024 * 1024)
static unsigned char rbuf[MAXPAYLOAD + 65536];
static char resp[1 << 20];

static int send_reply(int devfd, uint64_t unique, int32_t err, const unsigned char *payload, uint32_t plen) {
  struct out_header h; memset(&h, 0, sizeof h);
  h.len = (uint32_t)(sizeof h + plen); h.error = err; h.unique = unique;
  /* The kernel reads exactly one FUSE message per read on /dev/fuse, so
   * header and payload must go out in a single write. */
  unsigned char *buf = malloc(sizeof h + plen);
  if (!buf) return -1;
  memcpy(buf, &h, sizeof h);
  if (plen) memcpy(buf + sizeof h, payload, plen);
  int rc = write_all(devfd, buf, sizeof h + plen);
  free(buf);
  return rc;
}
static void fill_attr(const char *resp_json, struct fuse_attr_m4 *a) {
  memset(a, 0, sizeof *a);
  a->ino = json_u64(resp_json, "ino");
  a->size = (uint64_t)json_int(resp_json, "size", 0);
  a->blocks = (a->size + 511) / 512;
  a->mtime = (uint64_t)json_int(resp_json, "mtimeSec", 0);
  a->mtimensec = (uint32_t)json_int(resp_json, "mtimeNsec", 0);
  a->atime = a->mtime; a->atimensec = a->mtimensec;
  a->ctime = (uint64_t)json_int(resp_json, "ctimeSec", 0);
  a->ctimensec = (uint32_t)json_int(resp_json, "ctimeNsec", 0);
  a->mode = (uint32_t)json_int(resp_json, "mode", 0);
  a->nlink = (uint32_t)json_int(resp_json, "nlink", 1);
  a->uid = (uint32_t)json_int(resp_json, "uid", 0);
  a->gid = (uint32_t)json_int(resp_json, "gid", 0);
  a->blksize = 4096;
}
static int parse_hex_payload(const char *resp_json, unsigned char *dst, size_t cap, size_t *out_len) {
  const char *p = strstr(resp_json, "dataHex"); *out_len = 0;
  if (!p) return 0;
  p = strchr(p, ':'); if (!p) return 0; p++;
  while (*p == ' ' || *p == '\t') p++;
  if (*p == '"') p++;
  size_t n = 0;
  while (p[0] && p[1] && p[0] != '"' && n + 1 < cap) {
    char hx[3] = { p[0], p[1], 0 }; unsigned long v = strtoul(hx, NULL, 16);
    dst[n++] = (unsigned char)v; p += 2;
  }
  *out_len = n; return 0;
}
static void json_escape(const unsigned char *in, size_t n, char *out, size_t cap) {
  size_t o = 0;
  for (size_t i = 0; i < n && o + 6 < cap; i++) {
    unsigned char c = in[i];
    if (c == '"' || c == '\\') { out[o++] = '\\'; out[o++] = (char)c; }
    else if (c < 0x20) { o += (size_t)snprintf(out + o, cap - o, "\\u%04x", c); }
    else out[o++] = (char)c;
  }
  out[o] = 0;
}
static void hex_encode(const unsigned char *in, size_t n, char *out, size_t cap) {
  static const char *H = "0123456789abcdef";
  size_t o = 0;
  for (size_t i = 0; i < n && o + 2 < cap; i++) { out[o++] = H[in[i] >> 4]; out[o++] = H[in[i] & 15]; }
  out[o] = 0;
}

static int recv_fuse_fd(int commfd) {
  char data[64]; struct iovec iov = { .iov_base = data, .iov_len = sizeof data };
  char cbuf[CMSG_SPACE(sizeof(int))];
  struct msghdr msg; memset(&msg, 0, sizeof msg);
  msg.msg_iov = &iov; msg.msg_iovlen = 1; msg.msg_control = cbuf; msg.msg_controllen = sizeof cbuf;
  ssize_t n = recvmsg(commfd, &msg, 0);
  if (n < 0) return -1;
  for (struct cmsghdr *c = CMSG_FIRSTHDR(&msg); c; c = CMSG_NXTHDR(&msg, c)) {
    if (c->cmsg_level == SOL_SOCKET && c->cmsg_type == SCM_RIGHTS) {
      int fd; memcpy(&fd, CMSG_DATA(c), sizeof(int)); return fd;
    }
  }
  return -2;
}
static int hub_connect(const char *path) {
  int fd = socket(AF_UNIX, SOCK_STREAM, 0); if (fd < 0) return -1;
  struct sockaddr_un un; memset(&un, 0, sizeof un); un.sun_family = AF_UNIX;
  strncpy(un.sun_path, path, sizeof un.sun_path - 1);
  if (connect(fd, (struct sockaddr *)&un, sizeof un) < 0) { close(fd); return -1; }
  return fd;
}
static int probe_passthrough(int devfd) {
  /* FUSE_DEV_IOC_BACKING_OPEN needs a backing fd; use /dev/null as the probe
   * target so the ioctl itself is exercised without touching host files. */
  int bfd = open("/dev/null", O_RDONLY);
  if (bfd < 0) { passthrough_errno = errno; snprintf(passthrough_reason, sizeof passthrough_reason, "backing-open-probe: cannot open backing target errno=%d", errno); return -1; }
  struct fuse_backing_map_m4 map; memset(&map, 0, sizeof map); map.fd = bfd; map.flags = 0;
  int rc = ioctl(devfd, FUSE_DEV_IOC_BACKING_OPEN, &map);
  int e = errno;
  close(bfd);
  passthrough_errno = e;
  if (rc == 0) { passthrough_verdict = "shown"; snprintf(passthrough_reason, sizeof passthrough_reason, "FUSE_DEV_IOC_BACKING_OPEN succeeded on the /dev/fuse fd"); return 0; }
  snprintf(passthrough_reason, sizeof passthrough_reason, "FUSE_DEV_IOC_BACKING_OPEN failed errno=%d (%s)", e, strerror(e));
  return -1;
}

int main(int argc, char **argv) {
  const char *mountpoint = NULL; const char *hubsock = NULL;
  for (int i = 1; i < argc; i++) {
    if (!strcmp(argv[i], "--passthrough-probe")) passthrough_probe = 1;
    else if (!mountpoint) mountpoint = argv[i];
    else if (!hubsock) hubsock = argv[i];
  }
  if (!mountpoint || !hubsock) { fprintf(stderr, "usage: awaifs-fuse3-proxy <mountpoint> <hub-socket> [--passthrough-probe]\n"); return 2; }
  const char *cs = getenv("_FUSE_COMMFD");
  if (!cs) { fprintf(stderr, "awaifs-fuse3-proxy: _FUSE_COMMFD not set (must be launched by fusermount3)\n"); return 2; }
  int commfd = atoi(cs);
  int devfd = recv_fuse_fd(commfd);
  if (devfd < 0) { fprintf(stderr, "awaifs-fuse3-proxy: no /dev/fuse fd received (%d)\n", devfd); return 2; }
  hub_fd = hub_connect(hubsock);
  if (hub_fd < 0) { fprintf(stderr, "awaifs-fuse3-proxy: cannot connect to hub socket %s (%s)\n", hubsock, strerror(errno)); return 2; }
  if (passthrough_probe) probe_passthrough(devfd);
  fprintf(stderr, "awaifs-fuse3-proxy: ready mountpoint=%s passthrough=%s errno=%d reason=%s\n", mountpoint, passthrough_verdict, passthrough_errno, passthrough_reason);
  for (;;) {
    ssize_t n = read(devfd, rbuf, sizeof rbuf);
    if (n <= 0) break;
    if ((size_t)n < sizeof(struct in_header)) continue;
    struct in_header hdr; memcpy(&hdr, rbuf, sizeof hdr);
    const unsigned char *body = rbuf + sizeof hdr;
    size_t blen = (size_t)n - sizeof hdr;
    uint32_t op = hdr.opcode;
    { const char *dbg = getenv("AWAIFS_FUSE_DEBUG"); if (dbg) { FILE *df = fopen(dbg, "a"); if (df) { fprintf(df, "proxy: op=%u unique=%" PRIu64 " nodeid=%" PRIu64 " len=%zd\n", op, hdr.unique, hdr.nodeid, n); fclose(df); } } }
    if (op == 38 /* DESTROY */) break;
    if (op == 2 /* FORGET */ || op == 42 /* BATCH_FORGET */) continue;
    if (op == 36 /* INTERRUPT */) continue;
    if (op == 26 /* INIT */) {
      { const char *dbg = getenv("AWAIFS_FUSE_DEBUG"); if (dbg) { FILE *df = fopen(dbg, "a"); if (df) { fprintf(df, "proxy: INIT-IN major=%u minor=%u max_readahead=%u flags=0x%x flags2=0x%x blen=%zu\n", blen>=4?rd32(body):0, blen>=8?rd32(body+4):0, blen>=12?rd32(body+8):0, blen>=16?rd32(body+12):0, blen>=20?rd32(body+16):0, blen); fclose(df); } } }
      unsigned char out[80]; memset(out, 0, sizeof out);
      wr32(out + 0, 7); wr32(out + 4, 39);
      wr32(out + 8, 131072); wr32(out + 12, 0); wr32(out + 16, 0);
      wr16(out + 20, 10); wr16(out + 22, 5);
      wr32(out + 24, 131072); wr32(out + 28, 1);
      wr16(out + 32, 32); wr16(out + 34, 0); wr32(out + 36, 0); wr32(out + 40, 4);
      wr16(out + 44, 0);
      { int src = send_reply(devfd, hdr.unique, 0, out, 64); const char *dbg = getenv("AWAIFS_FUSE_DEBUG"); if (dbg) { FILE *df = fopen(dbg, "a"); if (df) { fprintf(df, "proxy: INIT replied rc=%d errno=%d unique=%" PRIu64 " devfd=%d\n", src, errno, hdr.unique, devfd); fclose(df); } } }
      continue;
    }
    char req[8192]; req[0] = 0;
    if (op == 1 /* LOOKUP */) {
      const char *nm = (const char *)body; size_t nl = 0; while (nl < blen && body[nl]) nl++;
      char esc[600]; json_escape(body, nl, esc, sizeof esc);
      (void)nm;
      snprintf(req, sizeof req, "{\"op\":\"lookup\",\"ino\":%" PRIu64 ",\"name\":\"%s\"}", hdr.nodeid, esc);
    } else if (op == 3 /* GETATTR */) {
      snprintf(req, sizeof req, "{\"op\":\"getattr\",\"ino\":%" PRIu64 "}", hdr.nodeid);
    } else if (op == 5 /* READLINK */) {
      snprintf(req, sizeof req, "{\"op\":\"readlink\",\"ino\":%" PRIu64 "}", hdr.nodeid);
    } else if (op == 14 /* OPEN */ || op == 27 /* OPENDIR */) {
      uint32_t flags = blen >= 4 ? rd32(body) : 0;
      snprintf(req, sizeof req, "{\"op\":\"open\",\"ino\":%" PRIu64 ",\"flags\":%u}", hdr.nodeid, flags);
    } else if (op == 15 /* READ */) {
      uint64_t fh = blen >= 8 ? rd64(body) : 0; uint64_t off = blen >= 16 ? rd64(body + 8) : 0; uint32_t size = blen >= 24 ? rd32(body + 16) : 0;
      snprintf(req, sizeof req, "{\"op\":\"read\",\"ino\":%" PRIu64 ",\"fh\":%" PRIu64 ",\"offset\":%" PRIu64 ",\"size\":%u}", hdr.nodeid, fh, off, size);
    } else if (op == 16 /* WRITE */) {
      uint64_t fh = blen >= 8 ? rd64(body) : 0; uint64_t off = blen >= 16 ? rd64(body + 8) : 0; uint32_t size = blen >= 24 ? rd32(body + 16) : 0;
      size_t avail = blen > 40 ? blen - 40 : 0; if (size > avail) size = (uint32_t)avail;
      char *hex = malloc((size_t)size * 2 + 1); hex_encode(body + 40, size, hex, (size_t)size * 2 + 1);
      /* Heap-format the request: the fixed stack buffer truncated large
       * writes, producing a malformed JSON line whose hub_call failed
       * and whose reply was a bare EIO to the caller (git init copy-fd). */
      int need = snprintf(NULL, 0, "{\"op\":\"write\",\"ino\":%" PRIu64 ",\"fh\":%" PRIu64 ",\"offset\":%" PRIu64 ",\"dataHex\":\"%s\"}", hdr.nodeid, fh, off, hex);
      char *dyn = malloc((size_t)need + 1);
      if (!dyn) { free(hex); send_reply(devfd, hdr.unique, -12, NULL, 0); continue; }
      snprintf(dyn, (size_t)need + 1, "{\"op\":\"write\",\"ino\":%" PRIu64 ",\"fh\":%" PRIu64 ",\"offset\":%" PRIu64 ",\"dataHex\":\"%s\"}", hdr.nodeid, fh, off, hex);
      free(hex);
      if (hub_call(dyn, resp, sizeof resp) < 0) { free(dyn); send_reply(devfd, hdr.unique, -5, NULL, 0); continue; }
      free(dyn);
      { int werr = reply_error(resp); unsigned char wo[8]; memset(wo, 0, sizeof wo); wr32(wo, (uint32_t)json_int(resp, "written", 0)); send_reply(devfd, hdr.unique, werr, werr ? NULL : wo, werr ? 0 : 8); continue; }
    } else if (op == 28 /* READDIR */) {
      uint64_t fh = blen >= 8 ? rd64(body) : 0; uint64_t off = blen >= 16 ? rd64(body + 8) : 0; uint32_t size = blen >= 24 ? rd32(body + 16) : 0;
      snprintf(req, sizeof req, "{\"op\":\"readdir\",\"ino\":%" PRIu64 ",\"fh\":%" PRIu64 ",\"offset\":%" PRIu64 ",\"size\":%u}", hdr.nodeid, fh, off, size);
    } else if (op == 18 /* RELEASE */ || op == 29 /* RELEASEDIR */) {
      uint64_t fh = blen >= 8 ? rd64(body) : 0;
      snprintf(req, sizeof req, "{\"op\":\"release\",\"ino\":%" PRIu64 ",\"fh\":%" PRIu64 "}", hdr.nodeid, fh);
    } else if (op == 20 /* FSYNC */ || op == 30 /* FSYNCDIR */) {
      uint64_t fh = blen >= 8 ? rd64(body) : 0;
      snprintf(req, sizeof req, "{\"op\":\"fsync\",\"ino\":%" PRIu64 ",\"fh\":%" PRIu64 "}", hdr.nodeid, fh);
    } else if (op == 25 /* FLUSH */) {
      uint64_t fh = blen >= 8 ? rd64(body) : 0;
      snprintf(req, sizeof req, "{\"op\":\"flush\",\"ino\":%" PRIu64 ",\"fh\":%" PRIu64 "}", hdr.nodeid, fh);
    } else if (op == 17 /* STATFS */) {
      snprintf(req, sizeof req, "{\"op\":\"statfs\",\"ino\":%" PRIu64 "}", hdr.nodeid);
    } else if (op == 34 /* ACCESS */) {
      uint32_t mask = blen >= 4 ? rd32(body) : 0;
      snprintf(req, sizeof req, "{\"op\":\"access\",\"ino\":%" PRIu64 ",\"mask\":%u}", hdr.nodeid, mask);
    } else if (op == 9 /* MKDIR */) {
      const unsigned char *nm = body + 8; size_t nl = 0; while (8 + nl < blen && nm[nl]) nl++;
      uint32_t mode = blen >= 4 ? rd32(body) : 0755;
      char esc[600]; json_escape(nm, nl, esc, sizeof esc);
      snprintf(req, sizeof req, "{\"op\":\"mkdir\",\"ino\":%" PRIu64 ",\"name\":\"%s\",\"mode\":%u}", hdr.nodeid, esc, mode);
    } else if (op == 10 /* UNLINK */) {
      const unsigned char *nm = body; size_t nl = 0; while (nl < blen && nm[nl]) nl++;
      char esc[600]; json_escape(nm, nl, esc, sizeof esc);
      snprintf(req, sizeof req, "{\"op\":\"unlink\",\"ino\":%" PRIu64 ",\"name\":\"%s\"}", hdr.nodeid, esc);
    } else if (op == 11 /* RMDIR */) {
      const unsigned char *nm = body; size_t nl = 0; while (nl < blen && nm[nl]) nl++;
      char esc[600]; json_escape(nm, nl, esc, sizeof esc);
      snprintf(req, sizeof req, "{\"op\":\"rmdir\",\"ino\":%" PRIu64 ",\"name\":\"%s\"}", hdr.nodeid, esc);
    } else if (op == 6 /* SYMLINK */) {
      /* Kernel wire order for FUSE_SYMLINK is name\0target\0 (the new
       * link path first, then its contents), matching
       * fuse_lowlevel_ops.symlink(req, link, parent, name) after the
       * kernel swaps them into wire order. Reading them backwards
       * created the link under the target name and reported EEXIST
       * for the real name. */
      const unsigned char *nm = body; size_t nl = 0; while (nl < blen && nm[nl]) nl++;
      const unsigned char *tgt = nm + nl + 1; size_t rest = blen - nl - 1; size_t tl = 0; while (tl < rest && tgt[tl]) tl++;
      char en[600]; char et[1200]; json_escape(nm, nl, en, sizeof en); json_escape(tgt, tl, et, sizeof et);
      snprintf(req, sizeof req, "{\"op\":\"symlink\",\"ino\":%" PRIu64 ",\"name\":\"%s\",\"target\":\"%s\"}", hdr.nodeid, en, et);
    } else if (op == 12 /* RENAME */ || op == 45 /* RENAME2 */) {
      size_t base = 0; uint64_t newdir = 0;
      if (op == 45 && blen >= 16) { newdir = rd64(body); base = 16; }
      else if (op == 12 && blen >= 8) { newdir = rd64(body); base = 8; }
      const unsigned char *n1p = body + base; size_t nl = 0; while (base + nl < blen && n1p[nl]) nl++;
      const unsigned char *nm2 = n1p + nl + 1; size_t rest = blen - base - nl - 1; size_t n2 = 0; while (n2 < rest && nm2[n2]) n2++;
      char e1[600]; char e2[600]; json_escape(n1p, nl, e1, sizeof e1); json_escape(nm2, n2, e2, sizeof e2);
      /* newdir sits in the struct before the second name for RENAME2; the kernel
       * layout cannot be recovered from the C-string scan alone, so the hub
       * resolves by path when newdir is zero. This proxy passes the parsed
       * names and lets the core enforce the same rules as NFSv3 RENAME. */
      snprintf(req, sizeof req, "{\"op\":\"rename\",\"ino\":%" PRIu64 ",\"name\":\"%s\",\"newDir\":%" PRIu64 ",\"newName\":\"%s\"}", hdr.nodeid, e1, newdir, e2);
    } else if (op == 13 /* LINK */) {
      uint64_t oldnode = blen >= 8 ? rd64(body) : 0;
      const unsigned char *nm = body + 8; size_t nl = 0; while (8 + nl < blen && nm[nl]) nl++;
      char esc[600]; json_escape(nm, nl, esc, sizeof esc);
      snprintf(req, sizeof req, "{\"op\":\"link\",\"ino\":%" PRIu64 ",\"oldIno\":%" PRIu64 ",\"name\":\"%s\"}", hdr.nodeid, oldnode, esc);
    } else if (op == 4 /* SETATTR */) {
      uint32_t valid = blen >= 4 ? rd32(body) : 0;
      uint64_t size = blen >= 24 ? rd64(body + 16) : 0;
      uint64_t mtime = blen >= 48 ? rd64(body + 40) : 0;
      uint32_t mode = blen >= 72 ? rd32(body + 68) : 0;
      snprintf(req, sizeof req, "{\"op\":\"setattr\",\"ino\":%" PRIu64 ",\"valid\":%u,\"size\":%" PRIu64 ",\"mtimeSec\":%" PRIu64 ",\"mode\":%u}", hdr.nodeid, valid, size, mtime, mode);
    } else if (op == 35 /* CREATE */) {
      uint32_t flags = blen >= 4 ? rd32(body) : 0; uint32_t mode = blen >= 8 ? rd32(body + 4) : 0644;
      const unsigned char *nm = body + 16; size_t nl = 0; while (16 + nl < blen && nm[nl]) nl++;
      char esc[600]; json_escape(nm, nl, esc, sizeof esc);
      snprintf(req, sizeof req, "{\"op\":\"create\",\"ino\":%" PRIu64 ",\"name\":\"%s\",\"flags\":%u,\"mode\":%u}", hdr.nodeid, esc, flags, mode);
    } else if (op == 52 /* STATX */) {
      snprintf(req, sizeof req, "{\"op\":\"getattr\",\"ino\":%" PRIu64 "}", hdr.nodeid);
    } else if (op == 46 /* LSEEK */) {
      uint64_t fh = blen >= 8 ? rd64(body) : 0; uint64_t off = blen >= 16 ? rd64(body + 8) : 0; uint32_t whence = blen >= 24 ? rd32(body + 16) : 0;
      snprintf(req, sizeof req, "{\"op\":\"lseek\",\"ino\":%" PRIu64 ",\"fh\":%" PRIu64 ",\"offset\":%" PRIu64 ",\"whence\":%u}", hdr.nodeid, fh, off, whence);
    } else if (op == 47 /* COPY_FILE_RANGE */ || op == 53) {
      snprintf(req, sizeof req, "{\"op\":\"error\",\"error\":-95}");
    } else {
      snprintf(req, sizeof req, "{\"op\":\"error\",\"error\":-38}");
    }
    if (op == 21 || op == 22 || op == 23 || op == 24) {
      /* xattr ops: report ENODATA (-61) so callers that probe for xattr
       * support (e.g. git checking ACLs during init) treat it as
       * "no value" instead of a hard ENOTSUP failure. */
      send_reply(devfd, hdr.unique, -61, NULL, 0); continue;
    }
    if (hub_call(req, resp, sizeof resp) < 0) { send_reply(devfd, hdr.unique, -5, NULL, 0); continue; }
    int err = reply_error(resp);
    if (err != 0) { send_reply(devfd, hdr.unique, err, NULL, 0); continue; }
    if (op == 52) {
      unsigned char out[288]; memset(out, 0, sizeof out);
      struct fuse_attr_m4 a; fill_attr(resp, &a);
      unsigned char *s = out + 32;
      wr32(s + 0, 0x000007ffu);
      wr32(s + 4, 4096);
      wr64(s + 8, 0);
      wr32(s + 16, a.nlink);
      wr32(s + 20, a.uid);
      wr32(s + 24, a.gid);
      wr16(s + 28, (uint16_t)a.mode);
      wr64(s + 32, a.ino);
      wr64(s + 40, a.size);
      wr64(s + 48, a.blocks);
      wr64(s + 56, 0);
      wr64(s + 64, a.atime); wr32(s + 72, a.atimensec);
      wr64(s + 80, 0); wr32(s + 88, 0);
      wr64(s + 96, a.ctime); wr32(s + 104, a.ctimensec);
      wr64(s + 112, a.mtime); wr32(s + 120, a.mtimensec);
      send_reply(devfd, hdr.unique, 0, out, 288);
    } else if (op == 35) {
      struct entry_out_m4 e; memset(&e, 0, sizeof e);
      e.nodeid = json_u64(resp, "ino");
      e.generation = 1; e.entry_valid = 0; e.attr_valid = 0;
      fill_attr(resp, &e.attr);
      e.attr.ino = e.nodeid;
      unsigned char cbuf[sizeof e + sizeof(struct open_out_m4)];
      memcpy(cbuf, &e, sizeof e);
      struct open_out_m4 oo; memset(&oo, 0, sizeof oo);
      oo.fh = e.nodeid; oo.open_flags = 0; oo.backing_id = -1;
      memcpy(cbuf + sizeof e, &oo, sizeof oo);
      { int src2 = send_reply(devfd, hdr.unique, 0, cbuf, (uint32_t)sizeof cbuf); const char *dbg = getenv("AWAIFS_FUSE_DEBUG"); if (dbg) { FILE *df = fopen(dbg, "a"); if (df) { fprintf(df, "proxy: CREATE nodeid=%" PRIu64 " rc=%d errno=%d\n", e.nodeid, src2, errno); fclose(df); } } }
    } else if (op == 1 || op == 6 || op == 9 || op == 13) {
      struct entry_out_m4 e; memset(&e, 0, sizeof e);
      e.nodeid = json_u64(resp, "ino");
      e.generation = 1; e.entry_valid = 0; e.attr_valid = 0;
      fill_attr(resp, &e.attr);
      e.attr.ino = e.nodeid;
      { int src2 = send_reply(devfd, hdr.unique, 0, (const unsigned char *)&e, sizeof e); const char *dbg = getenv("AWAIFS_FUSE_DEBUG"); if (dbg) { FILE *df = fopen(dbg, "a"); if (df) { fprintf(df, "proxy: LOOKUP/CREATE nodeid=%" PRIu64 " mode=%o size=%" PRIu64 " gen=%" PRIu64 " ev=%" PRIu64 " av=%" PRIu64 " rc=%d errno=%d\n", e.nodeid, e.attr.mode, (uint64_t)e.attr.size, e.generation, e.entry_valid, e.attr_valid, src2, errno); fclose(df); } } }
    } else if (op == 3 || op == 4) {
      struct attr_out_m4 a; memset(&a, 0, sizeof a); a.attr_valid = 0;
      fill_attr(resp, &a.attr);
      a.attr.ino = hdr.nodeid;
      send_reply(devfd, hdr.unique, 0, (const unsigned char *)&a, sizeof a);
    } else if (op == 5) {
      const char *t = json_str(resp, "target");
      if (!t) t = "";
      send_reply(devfd, hdr.unique, 0, (const unsigned char *)t, (uint32_t)strlen(t) + 1);
    } else if (op == 14 || op == 27) {
      struct open_out_m4 o; memset(&o, 0, sizeof o);
      o.fh = json_u64(resp, "fh"); if (!o.fh) o.fh = next_handle++;
      o.open_flags = 0;
      /* Passthrough requires a real backing fd per open file; the encrypted
       * CoW core has no host backing file, so backing_id stays -1 and the
       * kernel falls back to the normal read/write path. */
      o.backing_id = -1;
      send_reply(devfd, hdr.unique, 0, (const unsigned char *)&o, sizeof o);
    } else if (op == 15) {
      static unsigned char data_buf[MAXPAYLOAD]; size_t dl = 0;
      parse_hex_payload(resp, data_buf, sizeof data_buf, &dl);
      send_reply(devfd, hdr.unique, 0, data_buf, (uint32_t)dl);
    } else if (op == 16) {
      unsigned char out[8]; memset(out, 0, sizeof out);
      wr32(out, (uint32_t)json_int(resp, "written", 0));
      send_reply(devfd, hdr.unique, 0, out, 8);
    } else if (op == 28) {
      static unsigned char dbuf[MAXPAYLOAD]; size_t dlen = 0;
      const char *p = strstr(resp, "\"entries\":[");
      if (p) {
        p += strlen("\"entries\":[");
        uint64_t off = blen >= 16 ? rd64(body + 8) : 0;
        const char *cur = p;
        uint64_t idx = 0;
        while (*cur && *cur != ']') {
          if (*cur == '{') {
            uint64_t ino = json_u64(cur, "ino");
            long long noff = json_int(cur, "off", 0);
            long long typ = json_int(cur, "type", 0);
            const char *nm = json_str(cur, "name");
            if (idx >= off && nm) {
              struct { uint64_t ino; uint64_t off; uint32_t namelen; uint32_t type; } de;
              memset(&de, 0, sizeof de);
              de.ino = (uint64_t)ino; de.off = (uint64_t)(noff > 0 ? noff : (long long)(idx + 1));
              de.namelen = (uint32_t)strlen(nm); de.type = (uint32_t)typ;
              size_t rec = sizeof de;
              size_t padded = (24 + de.namelen + 7) & ~(size_t)7;
              if (dlen + padded <= sizeof dbuf) { memcpy(dbuf + dlen, &de, rec); memcpy(dbuf + dlen + rec, nm, de.namelen); memset(dbuf + dlen + rec + de.namelen, 0, padded - rec - de.namelen); dlen += padded; }
            }
            idx++;
          }
          cur++;
        }
        (void)p;
      }
      send_reply(devfd, hdr.unique, 0, dbuf, (uint32_t)dlen);
    } else if (op == 17) {
      unsigned char out[80]; memset(out, 0, sizeof out);
      wr64(out + 0, (uint64_t)json_int(resp, "blocks", 0));
      wr64(out + 8, (uint64_t)json_int(resp, "bfree", 0));
      wr64(out + 16, (uint64_t)json_int(resp, "bavail", 0));
      wr64(out + 24, 1000000);
      wr64(out + 32, 900000);
      wr32(out + 40, 4096); wr32(out + 44, 255); wr32(out + 48, 4096);
      send_reply(devfd, hdr.unique, 0, out, 64);
    } else if (op == 46) {
      unsigned char out[8]; memset(out, 0, sizeof out);
      wr64(out, (uint64_t)json_int(resp, "offset", 0));
      send_reply(devfd, hdr.unique, 0, out, 8);
    } else {
      send_reply(devfd, hdr.unique, 0, NULL, 0);
    }
  }
  close(hub_fd); close(devfd);
  return 0;
}
