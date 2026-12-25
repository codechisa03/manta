import { describe, expect, it } from 'vitest'
import { mantaCliInvocations, runsMantaOrchestrationWait } from './manta-cli-invocations'
import { parseMantaBrowserCommand } from '../browser/automation/manta-browser-cli-commands'

describe('mantaCliInvocations and runsMantaOrchestrationWait', () => {
  it('keeps shell redirections (2>&1, &>) inside the same command segment and excludes redirection operands', () => {
    expect(runsMantaOrchestrationWait('manta orchestration check 2>&1 --wait')).toBe(true)
    expect(runsMantaOrchestrationWait('manta orchestration check &>out.log --wait')).toBe(true)
    expect(runsMantaOrchestrationWait('manta orchestration check >"out.log" --wait')).toBe(true)
    expect(runsMantaOrchestrationWait('manta >out".log" orchestration check --wait')).toBe(true)
    expect(runsMantaOrchestrationWait('manta orchestration check &> --wait')).toBe(false)
    expect(runsMantaOrchestrationWait('manta orchestration check > --wait')).toBe(false)
    expect(runsMantaOrchestrationWait('manta orchestration check 2>&1 | tee log.txt --wait')).toBe(
      false
    )
    expect(runsMantaOrchestrationWait('manta orchestration check --wait 2>&1 | tee log.txt')).toBe(
      true
    )
    expect(parseMantaBrowserCommand('manta browser click 2>&1 --page p1')?.pageId).toBe('p1')
  })

  it('preserves quoted and escaped redirection-like arguments', () => {
    expect(parseMantaBrowserCommand('manta type --input ">" --page p1')?.pageId).toBe('p1')
    expect(parseMantaBrowserCommand("manta type --input '>' --page p1")?.pageId).toBe('p1')
    expect(mantaCliInvocations('manta type --input ">" --page p1')).toEqual([
      ['type', '--input', '>', '--page', 'p1']
    ])
    expect(mantaCliInvocations('manta type --input \\> --page p1')).toEqual([
      ['type', '--input', '>', '--page', 'p1']
    ])
    expect(mantaCliInvocations('manta type --input ">out.log" --page p1')).toEqual([
      ['type', '--input', '>out.log', '--page', 'p1']
    ])
    expect(mantaCliInvocations('manta type --input \\>out.log --page p1')).toEqual([
      ['type', '--input', '>out.log', '--page', 'p1']
    ])
  })

  it('respects backslash-escaped quotes, backslashes, and escaped redirection characters', () => {
    expect(runsMantaOrchestrationWait('echo "say \\" ; manta orchestration check --wait"')).toBe(
      false
    )
    expect(runsMantaOrchestrationWait('echo "dir\\\\" && manta orchestration check --wait')).toBe(
      true
    )
    expect(runsMantaOrchestrationWait("echo 'dir\\' && manta orchestration check --wait")).toBe(true)
    expect(runsMantaOrchestrationWait('echo foo\\;manta orchestration check --wait')).toBe(false)
    expect(runsMantaOrchestrationWait('echo \\>& manta orchestration check --wait')).toBe(true)
  })

  it('preserves Windows executable paths without corrupting backslashes', () => {
    expect(mantaCliInvocations('C:\\Users\\dev\\manta.exe orchestration check --wait')).toEqual([
      ['orchestration', 'check', '--wait']
    ])
  })
})
