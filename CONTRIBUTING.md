# Contributing

Contributions to `maxq-js` are welcome.

## Development setup

This package targets Node.js 22+ and has zero runtime or development dependencies.

## Verification

Run the test suite:

```sh
npm test
```

Run the TypeScript declaration check:

```sh
npm exec --yes --ignore-scripts --package=typescript@5.9.3 -- tsc --noEmit --strict --module nodenext checks/types.ts
```

Run the packaged module and README example check:

```sh
npm pack --ignore-scripts
npm install --prefix /tmp/maxq-js-consumer --ignore-scripts ./maxqdb-js-*.tgz
node checks/readme.mjs /tmp/maxq-js-consumer
```

## Pull requests

1. Create a feature or fix branch from `main`.
2. Keep changes focused and maintain zero runtime dependencies.
3. Ensure all tests, type checks, and README checks pass before opening a pull request.

## License

By contributing to `maxq-js`, you agree that your contributions will be licensed under the [MIT License](./LICENSE).
