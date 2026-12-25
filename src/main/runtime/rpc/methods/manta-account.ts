import { defineMethod, defineStreamingMethod, type RpcContext } from '../core'
import { rpcCallerOperationKey } from '../callers/rpc-caller-identity'
import type { MantaServerSignIn } from '../../../manta-profiles/manta-server-sign-in'
import { resolveMantaServerSignIn } from '../../../manta-profiles/manta-server-sign-in-slot'
import {
  MantaAccountSelectOrgParams,
  MantaAccountSignInCompleteParams,
  MantaAccountSignInFlowParams,
  MantaAccountSignInStartParams,
  MantaAccountSignInWaitParams,
  MantaAccountUnsubscribeParams
} from '../../../../shared/rpc-contract/manta-account-params'

// Per-process counter: same-millisecond subscriptions must not evict each other's cleanup.
let subscriptionSeq = 0

async function server(): Promise<MantaServerSignIn> {
  const installed = await resolveMantaServerSignIn()
  if (!installed) {
    throw new Error('Signing in to Manta is not available on this host. Update Manta on it.')
  }
  return installed
}

function flowOwner({ caller }: Pick<RpcContext, 'caller'>): string {
  if (!caller) {
    throw new Error('This client cannot sign this host in.')
  }
  return rpcCallerOperationKey(caller)
}

// `workspace`: anyone who can run commands here could run the sign-in in a terminal anyway.
export const MANTA_ACCOUNT_METHODS = [
  defineMethod({
    name: 'mantaAccount.status',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: async () => (await server()).status()
  }),
  defineMethod({
    name: 'mantaAccount.signIn.start',
    permission: 'workspace',
    share: 'not-shared',
    params: MantaAccountSignInStartParams,
    handler: async ({ switchAccount, approveInBrowser }, ctx) =>
      (await server()).startSignIn(flowOwner(ctx), switchAccount ? 'switch-account' : 'sign-in', {
        approveInBrowser
      })
  }),
  defineMethod({
    name: 'mantaAccount.signIn.wait',
    permission: 'workspace',
    share: 'not-shared',
    params: MantaAccountSignInWaitParams,
    handler: async ({ flowId, afterRevision }, ctx) =>
      (await server()).waitSignIn(flowOwner(ctx), flowId, afterRevision, ctx.signal)
  }),
  defineMethod({
    name: 'mantaAccount.signIn.complete',
    permission: 'workspace',
    share: 'not-shared',
    params: MantaAccountSignInCompleteParams,
    handler: async ({ flowId, code, state, redirectUri }, ctx) =>
      (await server()).completeSignIn(flowOwner(ctx), flowId, { code, state, redirectUri })
  }),
  defineMethod({
    name: 'mantaAccount.signIn.cancel',
    permission: 'workspace',
    share: 'not-shared',
    params: MantaAccountSignInFlowParams,
    handler: async ({ flowId }, ctx) => (await server()).cancelSignIn(flowOwner(ctx), flowId)
  }),
  defineMethod({
    name: 'mantaAccount.selectOrg',
    permission: 'workspace',
    share: 'not-shared',
    params: MantaAccountSelectOrgParams,
    handler: async ({ orgId }) => (await server()).selectOrg(orgId)
  }),
  defineMethod({
    name: 'mantaAccount.signOut',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: async () => (await server()).signOut()
  }),
  defineStreamingMethod({
    name: 'mantaAccount.subscribe',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: async (_params, { runtime, connectionId }, emit) => {
      const account = await server()
      await new Promise<void>((resolve) => {
        const unsubscribe = account.onChanged((status) => emit({ type: 'status', status }))
        const subscriptionId = `manta-account-${connectionId ?? 'inproc'}-${++subscriptionSeq}`
        runtime.registerSubscriptionCleanup(
          subscriptionId,
          () => {
            unsubscribe()
            emit({ type: 'end' })
            resolve()
          },
          connectionId
        )
        emit({ type: 'ready', subscriptionId, status: account.status() })
      })
    }
  }),
  defineMethod({
    name: 'mantaAccount.unsubscribe',
    permission: 'workspace',
    share: 'not-shared',
    params: MantaAccountUnsubscribeParams,
    handler: async ({ subscriptionId }, { runtime }) => {
      runtime.cleanupSubscription(subscriptionId)
      return { unsubscribed: true }
    }
  })
]
