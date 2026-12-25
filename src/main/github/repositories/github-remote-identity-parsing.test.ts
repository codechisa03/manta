import { describe, expect, it } from 'vitest'
import {
  gitHubSshConfigHostAlias,
  parseGitHubOwnerRepo,
  parseGitHubOwnerRepoWithResolvedSshHostname,
  parseGitHubRemoteIdentity
} from './github-remote-identity-parsing'

describe('parseGitHubOwnerRepo', () => {
  it('parses SCP-style GitHub SSH remotes with leading or trailing slashes', () => {
    expect(parseGitHubOwnerRepo('git@github.com:/stablyai/manta.git')).toEqual({
      owner: 'stablyai',
      repo: 'manta'
    })
    expect(parseGitHubOwnerRepo('git@github.com:stablyai/manta/')).toEqual({
      owner: 'stablyai',
      repo: 'manta'
    })
    expect(parseGitHubOwnerRepo('git@github.com:/stablyai/manta.git/')).toEqual({
      owner: 'stablyai',
      repo: 'manta'
    })
  })

  it('preserves SSH host alias expansion for SCP-style remotes with a leading slash', () => {
    const remote = 'git@github-work:/stablyai/manta.git'
    expect(parseGitHubRemoteIdentity(remote)).toEqual({
      host: 'github-work',
      owner: 'stablyai',
      repo: 'manta'
    })
    expect(gitHubSshConfigHostAlias(remote)).toBe('github-work')
    expect(parseGitHubOwnerRepoWithResolvedSshHostname(remote, 'github.com')).toEqual({
      owner: 'stablyai',
      repo: 'manta'
    })
  })

  it('rejects SCP-style remotes with nested paths or empty repo names', () => {
    expect(parseGitHubRemoteIdentity('git@github.com:group/sub/repo.git')).toBeNull()
    expect(parseGitHubRemoteIdentity('git@github.com:stablyai/.git')).toBeNull()
  })
})
