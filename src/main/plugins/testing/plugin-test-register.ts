/** `node --import manta-test-register.mjs`: installs the plugin test hooks shipped beside it. */
import { register } from 'node:module'

register('./manta-test-hooks.mjs', import.meta.url)
