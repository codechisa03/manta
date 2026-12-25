// Sample plugin runs in a lazily forked plain-Node worker; its default export receives commands, events and capability-gated host API.
export default function activate(manta) {
  manta.commands.register('hello-ping', async () => {
    const stored = await manta.host.call('storage.get', { key: 'pings' })
    const count = (typeof stored?.value === 'number' ? stored.value : 0) + 1
    await manta.host.call('storage.set', { key: 'pings', value: count })
    // A string result is shown as-is in Manta; objects are shown as JSON.
    return count === 1 ? 'Pong! First ping.' : `Pong! ${count} pings so far.`
  })

  manta.events.on('workspace.created', async (payload) => {
    manta.log(`${payload.kind} created: ${payload.workspaceId} at ${payload.path}`)
    await manta.host.call('notifications.show', {
      title: 'Workspace created',
      body: payload.path
    })
  })

  manta.events.on('agent.status.changed', (payload) => {
    manta.log(`agent status: ${payload.state} in ${payload.workspaceId ?? 'unknown workspace'}`)
  })
}
