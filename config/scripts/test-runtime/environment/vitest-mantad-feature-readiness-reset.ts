// A startMantad test that fails partway must not leave latches closed: later tests in the worker would wait 10 s.
import { afterEach } from 'vitest'
import { _resetMantadFeatureReadinessForTests } from '../../../../src/main/runtime/rpc/startup/mantad-readiness'

afterEach(() => {
  _resetMantadFeatureReadinessForTests()
})
