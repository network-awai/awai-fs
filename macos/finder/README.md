# A saved drive in Finder (AWAI-4402)

Shows the newest commit of an awai-graph-v1 drive in Finder, read-only. Working files stay on APFS. For synthetic data
only so far.

| | |
|---|---|
| `service.cljs` | Holds the key and reads the drive. Answers on 127.0.0.1, to whoever has the token. |
| `Provider.swift`, `Service.swift` | The sandboxed File Provider extension. It has the token, never the key. |
| `main.swift` | The app that carries it: `register`, `refresh`, `remove`, `list`. Only touches the domain `awai-fs-test`. |
| `check.mts` | Checks listing, reading and refusals on synthetic data (`node macos/finder/check.mts`). Signs and registers nothing. |
| `faults.py` | Checks a registered folder when the service or a save is killed, or data is damaged. |
| `build.mts` | Builds the app (`node macos/finder/build.mts`), unsigned unless given an identity. |

Signing and registering need the owner's approval. After registering, turn the
extension on in System Settings (General, Login Items & Extensions), and run `refresh` after each commit.

Known limits:

- The first read of a file takes about 0.65 s, mostly in macOS. Later reads are local.
- A file is read into the service's memory whole before it is sent.
- The token is kept in the registered domain's `userInfo`.
- Starting the service again with the same state file keeps the port. If another program has taken it, the service doesn't start.
- While the service is stopped, another program on this Mac could take its port and be sent the token.
