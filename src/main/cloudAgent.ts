export interface CloudSubscription {
  state: 'active' | 'paused' | 'revoked' | 'expired'
  expiresAt: number | null
  request: {
    term: 'month' | 'year'
    status: 'pending' | 'approved' | 'rejected'
    requestedAt: number
  } | null
}

export interface CloudQuotaWindow {
  label: string
  remainingPercent: number
  resetsAt?: number
}
