import { Transform, type TransformCallback } from 'node:stream'
import {
  MANTAD_STDIO_BRIDGE_NO_NODE,
  MANTAD_STDIO_BRIDGE_READY,
  MANTAD_STDIO_BRIDGE_REFUSED,
  type MantadStdioBridgeMode
} from './mantad-stdio-bridge-script'

export type MantadStdioBridgeSignal = 'ready' | 'refused' | 'no-node'

// Bound login-profile noise before declaring the channel unusable.
const MAX_PRELUDE_BYTES = 64 * 1024
const NEWLINE = 0x0a

function sentinelOf(line: string): MantadStdioBridgeSignal | null {
  const trimmed = line.trim()
  if (trimmed === MANTAD_STDIO_BRIDGE_READY) {
    return 'ready'
  }
  if (trimmed.startsWith(MANTAD_STDIO_BRIDGE_REFUSED)) {
    return 'refused'
  }
  return trimmed === MANTAD_STDIO_BRIDGE_NO_NODE ? 'no-node' : null
}

/** Emit one sentinel signal; pass bytes only after ready, never after refused/no-node. */
export class MantadStdioBridgeDecoder extends Transform {
  private prelude: Buffer = Buffer.alloc(0)
  private signal: MantadStdioBridgeSignal | null = null
  private pendingLine = ''

  constructor(private readonly mode: MantadStdioBridgeMode) {
    super()
  }

  get bridgeSignal(): MantadStdioBridgeSignal | null {
    return this.signal
  }

  override _transform(chunk: Buffer, _encoding: BufferEncoding, done: TransformCallback): void {
    if (this.signal === 'ready') {
      this.forward(chunk)
      done()
      return
    }
    if (this.signal) {
      done()
      return
    }
    this.prelude = Buffer.concat([this.prelude, chunk])
    let newline = this.prelude.indexOf(NEWLINE)
    while (newline !== -1) {
      const signal = sentinelOf(this.prelude.subarray(0, newline).toString('latin1'))
      this.prelude = this.prelude.subarray(newline + 1)
      if (signal) {
        this.signal = signal
        this.emit('signal', signal)
        const rest = this.prelude
        this.prelude = Buffer.alloc(0)
        if (signal === 'ready' && rest.length > 0) {
          this.forward(rest)
        }
        done()
        return
      }
      newline = this.prelude.indexOf(NEWLINE)
    }
    done(
      this.prelude.length > MAX_PRELUDE_BYTES
        ? new Error('The SSH host printed no stdio bridge sentinel.')
        : undefined
    )
  }

  private forward(chunk: Buffer): void {
    if (this.mode === 'raw') {
      this.push(chunk)
      return
    }
    const lines = (this.pendingLine + chunk.toString('latin1')).split('\n')
    this.pendingLine = lines.pop() ?? ''
    for (const line of lines) {
      const encoded = line.trim()
      if (encoded) {
        this.push(Buffer.from(encoded, 'base64'))
      }
    }
  }
}

export class MantadStdioBridgeBase64Encoder extends Transform {
  override _transform(chunk: Buffer, _encoding: BufferEncoding, done: TransformCallback): void {
    done(null, `${chunk.toString('base64')}\n`)
  }
}
