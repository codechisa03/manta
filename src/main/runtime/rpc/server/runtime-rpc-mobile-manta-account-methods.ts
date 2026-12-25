/** The host's own Manta account sign-in, which a phone runs on the host it names; spread into the
 *  execution-host routes. Signing in/out needs the same power as running commands on the host. */
export const MOBILE_MANTA_ACCOUNT_RPC_METHODS = [
  'mantaAccount.selectOrg',
  'mantaAccount.signIn.cancel',
  'mantaAccount.signIn.complete',
  'mantaAccount.signIn.start',
  'mantaAccount.signIn.wait',
  'mantaAccount.signOut',
  'mantaAccount.status',
  'mantaAccount.subscribe',
  'mantaAccount.unsubscribe'
] as const
