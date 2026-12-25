import { expect, it } from 'vitest'
import {
  claimHostMallocTunables,
  dropInheritedMantaIdentityEnv,
  withHostProcessBootstrap
} from './host-process-bootstrap'

it('rejects copied and expired tokens before changing the host environment', () => {
  const env = { MANTA_PANE_KEY: 'pane', MANTA_HOST_MALLOC_TUNABLES: 'host', GLIBC_TUNABLES: 'host' }
  const original = { ...env }
  const expired = withHostProcessBootstrap(
    'daemon-entry',
    (host) => {
      expect(() => dropInheritedMantaIdentityEnv({ ...host })).toThrow()
      expect(() => claimHostMallocTunables({ ...host })).toThrow()
      return host
    },
    env
  )
  expect(() => dropInheritedMantaIdentityEnv(expired)).toThrow()
  expect(() => claimHostMallocTunables(expired)).toThrow()
  expect(env).toEqual(original)
})
