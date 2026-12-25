import { test } from '../desktop/electron-fixtures/manta-app'
import { expect } from '@stablyai/playwright-test'
import {
  configureGoldenStubAgent,
  getGoldenStubAgentLaunchEnv,
  GOLDEN_STUB_EXIT_MARKER,
  launchGoldenStubAgentFromNewTab
} from './golden-stub-agent'
import {
  ensureTerminalVisible,
  waitForActiveWorktree,
  waitForSessionReady
} from '../desktop/renderer-probes/store'
import { waitForRestoredTerminalInputReady } from '../terminal/readiness/restored-terminal-input-readiness'
import { focusActiveTerminalInput, waitForActivePanePtyId } from '../terminal/input/terminal'
import { waitForTerminalOutput } from '../terminal/layout/terminal-pane-operations'
import { createTerminalTabFromMenu } from '../terminal/layout/terminal-tab-menu'

test.use({ launchEnv: getGoldenStubAgentLaunchEnv() })

// Split the marker so terminal input echo cannot impersonate successful shell execution.
function buildSplitMarkerEcho(prefix: string, suffix: string): { command: string; marker: string } {
  const command =
    process.platform === 'win32'
      ? `Write-Output ('${prefix}' + '${suffix}')`
      : `echo "${prefix}""${suffix}"`
  return { command, marker: `${prefix}${suffix}` }
}

test('opens a clean live shell after an agent exits', async ({ electronApp, mantaPage }) => {
  if (process.platform === 'linux' && process.env.MANTA_BACKGROUND_LAUNCH === '1') {
    // Hidden Linux windows can stop producing the frames Playwright needs for click stability.
    const window = await electronApp.browserWindow(mantaPage)
    await window.evaluate((win) => win.webContents.setBackgroundThrottling(false))
  }
  await waitForSessionReady(mantaPage)
  await waitForActiveWorktree(mantaPage)
  await ensureTerminalVisible(mantaPage)
  await configureGoldenStubAgent(mantaPage)
  await launchGoldenStubAgentFromNewTab(mantaPage)

  await mantaPage.keyboard.type('exit')
  await mantaPage.keyboard.press('Enter')
  await waitForTerminalOutput(mantaPage, GOLDEN_STUB_EXIT_MARKER, 15_000)

  const tabsBeforeShell = await mantaPage.locator('[data-testid="sortable-tab"]').count()
  await createTerminalTabFromMenu(mantaPage)
  await expect(mantaPage.locator('[data-testid="sortable-tab"]')).toHaveCount(tabsBeforeShell + 1)
  const shellPtyId = await waitForActivePanePtyId(mantaPage)
  // A bound pane can precede transport readiness; wait or marker keystrokes may be dropped.
  expect(await waitForRestoredTerminalInputReady(mantaPage, shellPtyId)).toBe(true)

  const afterAgent = buildSplitMarkerEcho('after-', 'agent')
  await focusActiveTerminalInput(mantaPage)
  await mantaPage.keyboard.type(afterAgent.command)
  await mantaPage.keyboard.press('Enter')
  await waitForTerminalOutput(mantaPage, afterAgent.marker, 15_000)

  const afterShiftEnter = buildSplitMarkerEcho('after-shift-', 'enter')
  await mantaPage.keyboard.press('Shift+Enter')
  await mantaPage.keyboard.type(afterShiftEnter.command)
  await mantaPage.keyboard.press('Enter')
  await waitForTerminalOutput(mantaPage, afterShiftEnter.marker, 15_000)
  await expect(mantaPage.locator('[data-testid="sortable-tab"]')).toHaveCount(tabsBeforeShell + 1)
})
