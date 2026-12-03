# T3CK Group ERP

```bash
pnpm install
```

Follow `docs/local-development.md` (Docker, the Supabase CLI, `.env.local`, seed data, the magic login), then:

```bash
pnpm dev
```

## Testing

```bash
pnpm test
```

Tests run against an in-memory fake of Supabase built from this repo's own SQL
schema, so no database is needed.

The suite is a pyramid, and each tier runs on its own:

```bash
pnpm test:unit
```

```bash
pnpm test:integration
```

```bash
pnpm test:e2e
```

See [docs/testing.md](docs/testing.md) for which tier a new test belongs in, how
to add one, and what the fake does and does not cover.
