export type MantaWorkspaceLayout = {
  path: string
  nestWorkspaces: boolean
}

export function normalizeWorkspaceDirHistory(value: unknown): MantaWorkspaceLayout[] {
  return Array.isArray(value) ? value.filter(isMantaWorkspaceLayout) : []
}

function isMantaWorkspaceLayout(value: unknown): value is MantaWorkspaceLayout {
  return (
    typeof value === 'object' &&
    value !== null &&
    'path' in value &&
    typeof value.path === 'string' &&
    'nestWorkspaces' in value &&
    typeof value.nestWorkspaces === 'boolean'
  )
}
