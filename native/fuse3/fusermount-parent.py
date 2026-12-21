#!/usr/bin/env python3
import array
import os
import socket
import subprocess
import sys


def main() -> int:
    if len(sys.argv) < 5:
        print("usage: fusermount-parent.py <proxy-bin> <mountpoint> <hub-socket> <fusermount3>", file=sys.stderr)
        return 2
    proxy_bin, mountpoint, hub_socket, fusermount3 = sys.argv[1:5]
    parent_sock, child_sock = socket.socketpair()
    env = dict(os.environ)
    env["_FUSE_COMMFD"] = str(child_sock.fileno())
    proc = subprocess.Popen([fusermount3, "-o", "subtype=awaifs", mountpoint], pass_fds=(child_sock.fileno(),), env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    child_sock.close()
    try:
        _data, ancdata, _flags, _addr = parent_sock.recvmsg(64, socket.CMSG_LEN(array.array("i").itemsize))
    except OSError as exc:
        print("fusermount-parent: recvmsg failed: " + str(exc), file=sys.stderr)
        try:
            proc.kill()
        except OSError:
            pass
        return 1
    fuse_fd = None
    for level, typ, cdata in ancdata:
        if level == socket.SOL_SOCKET and typ == socket.SCM_RIGHTS:
            fds = array.array("i")
            fds.frombytes(cdata[:array.array("i").itemsize])
            if len(fds) >= 1:
                fuse_fd = fds[0]
    if fuse_fd is None:
        err = proc.stderr.read(2000).decode("utf-8", "replace") if proc.stderr else ""
        print("fusermount-parent: no fd received rc=" + str(proc.poll()) + ": " + err, file=sys.stderr)
        try:
            proc.kill()
        except OSError:
            pass
        return 1
    proxy_parent, proxy_child = socket.socketpair()
    env2 = dict(os.environ)
    env2["_FUSE_COMMFD"] = str(proxy_child.fileno())
    proxy = subprocess.Popen([proxy_bin, mountpoint, hub_socket], pass_fds=(proxy_child.fileno(),), env=env2, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    proxy_child.close()
    proxy_parent.sendmsg([b"FUSE_FD"], [(socket.SOL_SOCKET, socket.SCM_RIGHTS, array.array("i", [fuse_fd]))])
    print("ready", flush=True)
    try:
        rc = proxy.wait()
    except KeyboardInterrupt:
        rc = 0
    try:
        subprocess.run([fusermount3, "-u", mountpoint], timeout=8, capture_output=True)
    except Exception:
        pass
    try:
        proc.wait(timeout=5)
    except Exception:
        try:
            proc.kill()
        except OSError:
            pass
    return 0 if rc == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
