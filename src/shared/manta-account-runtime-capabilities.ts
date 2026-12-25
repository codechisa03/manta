// Host-advertised: mantaAccount.* lets a client sign this host's Manta account in and out.
export const MANTA_ACCOUNT_SERVER_SIGN_IN_RUNTIME_CAPABILITY =
  'manta-account.server-sign-in.v1' as const

// Host-advertised: `mantaAccount.signIn.start` takes `approveInBrowser`, so nothing is pasted back.
export const MANTA_ACCOUNT_APPROVE_IN_BROWSER_RUNTIME_CAPABILITY =
  'manta-account.server-sign-in.approve-in-browser.v1' as const
