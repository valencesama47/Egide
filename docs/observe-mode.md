# Observe mode

A rate limit that is too low blocks real users. With `mode: "observe"`, Egide logs the requests that a limit would block and lets them through, so you can set your limits on real traffic first.

## What changes

| Check | `enforce` | `observe` |
| --- | --- | --- |
| `ipLimit` and route `limit` | 429 | **Logged, the request goes on** |
| Identification | 401 | 401 |
| Input validation | 400 | 400 |
| `who` | 404 | 404 |
| Routes outside Egide | The app does not start | The app does not start |

Access rules always apply: observing them would mean serving the data of other users.

## Use it

1. Deploy with `mode: "observe"` and your first guess for the route limits, without `ipLimit`. The event does not say whether `ipLimit` or the route limit was passed, so tune one, then the other.
2. Let it run over a typical period, a full week if your traffic follows the week.
3. Look for incidents where `signal` is `limit.exceeded`:

   ```json
   {"type":"incident","id":"...","at":"2026-12-13T16:47:37.341Z","route":"POST /notes","actorHash":"32e8b999...","signal":"limit.exceeded","score":15,"action":"block","mode":"observe"}
   ```

   `"action":"block"` with `"mode":"observe"` means that `enforce` would have blocked this request.
4. If the same route shows up for many different `actorHash` values, its limit is probably too low. If only a few values show up, look closer: it may be abuse, or many people behind one IP address.
5. Add `ipLimit` and do the same.
6. Switch to `mode: "enforce"`.

Do not forget the last step: in `observe` mode nothing slows down a brute force attack. Reading the mode from an environment variable lets you switch without a new build.
