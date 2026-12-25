# Two devices save the same volume at the same moment (AWAI-4133, AWAI-4130)

2026-12-25, over yataverse.com and its Backblaze B2 store. Numbers: [result.json](result.json). Program: `rust/sync/examples/two_devices.rs`.

Two devices of one made-up account, each with its own storage host and the real sync, changed the same file and sent their commits
within 1 millisecond of each other. This was done 8 times. The server was the released code as a Worker version at 0 percent of the traffic, with
this one account on its list. It was taken away afterwards.

| Checked in every round | Result |
|---|---|
| Exactly one commit is taken | 8 of 8; device A was first 3 times, device B 5 times |
| The other one is refused with a reason | 8 of 8: 409 `commit-in-progress`, shown as 「サーバが混み合っています。あとでもう一度送ります。」 |
| The next try, 5 seconds later | sends nothing: both devices have changed. The text is 「別の端末で、より新しい内容が保存されています。この端末の変更は送っていません。」; Drive shows 「この端末と別の端末の両方で変更されています」 |
| The refused device keeps its own text | 8 of 8 |
| It loads the newer version, the app asks, and it saves again | 8 of 8 |
| The first device then sees that there is something newer, and loads it | 8 of 8 |
| The server's record afterwards | 17 commits, each one continuing the one before |

Both devices ran on one computer and sent from one address. The answer `base-epoch-stale` did not come up here: with commits this close together, the
second one always met the first one still being written.
