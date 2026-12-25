// Shallow polling avoids recursive FSEvents churn; two-second discovery complements immediate Manta mutation notifications.
export const WORKTREE_BASE_POLL_INTERVAL_MS = 2_000
