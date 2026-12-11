# A saved drive in Finder (AWAI-4402)

Shows the newest commit of an awai-graph-v1 drive in Finder, read-only. Working files stay on APFS. For synthetic data
only so far.

| | |
|---|---|
| `service.cljs` | Holds the key and reads the drive. Answers on 127.0.0.1, to whoever has the token. |
| `Provider.swift`, `Service.swift` | The sandboxed File Provider extension. It has the token, never the key. |
| `main.swift` | The app that carries it: `register`, `refresh`, `remove`, `list`. Only touches the domain `awai-fs-test`. |
| `check.sh` | Checks listing, reading and refusals on synthetic data. Signs and registers nothing. |
| `build.sh` | Builds the app, unsigned unless given an identity. |

Signing and registering need the owner's approval. After registering, run `refresh` after each commit.

Known limits:

- A file is read into the service's memory whole before it is sent.
- The token is kept in the registered domain's `userInfo`.
- Starting the service again with the same state file keeps the port. If another program has taken it, the service doesn't start.
- While the service is stopped, another program on this Mac could take its port and be sent the token.
