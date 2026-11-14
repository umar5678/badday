// The checks version 0.1 will hold. `pnpm status` reads the planned total from this list.
export const planned: Record<string, string[]> = {
  replay: ['duplicate-submit', 'retry-later', 'key-reuse', 'key-cross-user', 'key-cross-route', 'keyless-duplicate', 'abandoned-retry', 'retry-in-flight'],
  webhooks: ['webhook-redelivery', 'webhook-burst', 'webhook-bad-signature', 'webhook-no-signature', 'webhook-stale-timestamp', 'webhook-tampered-body', 'webhook-unknown-type'],
  input: ['cursor-garbage', 'cursor-truncated', 'cursor-cross-user', 'limit-huge', 'limit-invalid', 'list-walk-under-writes', 'body-too-large', 'broken-json', 'error-leak'],
  access: ['no-credentials', 'garbage-token', 'cross-user-read', 'cross-user-update', 'cross-user-delete', 'cross-user-list', 'protected-fields'],
}
