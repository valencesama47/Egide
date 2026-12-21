# Security policy

## Supported versions

Only the latest published version receives security fixes.

## Reporting a vulnerability

Report vulnerabilities privately through GitHub: [open a private report](https://github.com/valencesama47/Egide/security/advisories/new) (repository "Security" tab, "Report a vulnerability"). Do not open a public issue, pull request or discussion.

Include the affected package and version, a description of the impact and the steps or code needed to reproduce it.

You will get an acknowledgment within 7 days. Once the issue is confirmed, a fix is prepared in a private fork and released with a GitHub security advisory that credits you, unless you prefer to stay anonymous.

## Scope

Egide is security tooling, so a bypass of its guarantees counts as a vulnerability, for example:

- a route that runs its handler although `who` did not return `true`, or for an anonymous caller when `who` is not `"public"`;
- an input field that reaches the handler without being declared in the schema;
- a denied request that can be told apart from an unknown route;
- request bodies, tokens or passwords written to the logs;
- a rate limit that can be evaded by forging `X-Forwarded-For` when `trustProxy` is `false`.

The limits listed in the documentation (see [Known limits](docs/limits.md)) are known and not treated as vulnerabilities.
