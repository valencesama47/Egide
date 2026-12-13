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

1. Deploy with `mode: "observe"` and your first guess for `ipLimit` and the route limits.
2. Let it run over a typical period, a full week if your traffic follows the week.
3. Look for incidents where `signal` is `limit.exceeded`:

   ```json
   {"type":"incident","id":"...","at":"2026-12-13T16:47:37.341Z","route":"POST /notes","actorHash":"32e8b999...","signal":"limit.exceeded","score":15,"action":"block","mode":"observe","limit":"route"}
   ```

   `"action":"block"` with `"mode":"observe"` means that `enforce` would have blocked this request. `limit` says which limit was passed: `"route"`, or `"ip"` for `ipLimit`. A request over both logs two incidents.
4. Start with `"limit":"ip"`. `actorHash` is then the hash of the IP address, and `route` is only the request that went over. Many different values mean that `ipLimit` is probably too low. A few values may be abuse, or many people behind one address.
5. Then look at `"limit":"route"`, where `actorHash` is the user, or the IP address of an anonymous caller. If the same route shows up for many different values, its limit is probably too low.
6. Switch to `mode: "enforce"`.

Do not forget the last step: in `observe` mode nothing slows down a brute force attack. Reading the mode from an environment variable lets you switch without a new build.
