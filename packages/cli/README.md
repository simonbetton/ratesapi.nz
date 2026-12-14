# Rates API CLI

Get current and historical New Zealand mortgage, personal loan, car loan, and credit card rates as JSON. The CLI uses the public Rates API, which requires no API key.

Requires Node.js 22 or later.

```sh
npm exec --package=ratesapi-nz -- ratesapi mortgage-rates --term-in-months 12
```

From this repository, run the same command directly.

```sh
node packages/cli/bin/ratesapi.js mortgage-rates --term-in-months 12
```

Run `ratesapi --help` for the commands and filters. Successful JSON responses go to stdout. Errors go to stderr with exit status 1 for a request failure or 2 for invalid command arguments.

[Rates API CLI documentation](https://www.ratesapi.nz/docs/api-reference/cli)
