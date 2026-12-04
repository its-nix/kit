# Product analytics for Nix ventures

Reuse the venture's web proxy, container runtime, secrets and agent workflow. Start with [self-hosted Umami](https://docs.umami.is/docs/install) when the venture needs funnels, replay and agent access and has room for PostgreSQL. Choose a different product only for a capability the team will act on.

1. Keep each venture and its synthetic tests in separate websites and viewer scopes. Keep the dashboard and [read-only MCP](https://docs.umami.is/docs/mcp) on a private transport. Publish the minimum first-party collection routes.
2. Instrument a short list of business outcomes from confirmed application behavior. Use static route labels, narrow event properties and fixed-choice feedback. Keep payments and other sensitive workflows out of the recorder. For sites serving children, default to no collection, exclude known student sessions and restrict replay to explicitly approved public screens. Check consent again immediately before sending.
3. Set replay and event retention, resource limits and an operational stop threshold. Test with synthetic data. Verify quiet behavior before opt-in and after withdrawal, a real stored event, access boundaries, and deletion or expiry. Test both a desktop and the mobile layout when the consent control moves.
4. Let the venture lead review closed, comparable windows. Corroborate a suspected problem before opening work. Use Todoist for the founder's decision or acceptance commitment and the active agent work surface for engineering and independent verification. After release, compare the same measure and record uncertainty if the sample is thin.

MeABeClick's reference integration includes a VPS runbook, flow definitions and a recurring review prompt. [Project runbook](https://github.com/its-nix/meabeclick/blob/main/docs/operations/product-analytics.md)
