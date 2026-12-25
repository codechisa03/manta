import { join } from 'node:path'
import type { ElectronApplication, Page } from '@stablyai/playwright-test'
import { test } from '../desktop/electron-fixtures/manta-app'
import { expect } from '@stablyai/playwright-test'
import { chooseOnboardingAgentSurface } from '../desktop/renderer-probes/onboarding-navigation'
import {
  ensureTerminalVisible,
  waitForActiveWorktree,
  waitForSessionReady
} from '../desktop/renderer-probes/store'
import { focusActiveTerminalInput, waitForActivePanePtyId } from '../terminal/input/terminal'
import {
  waitForActiveTerminalManager,
  waitForTerminalOutput
} from '../terminal/layout/terminal-pane-operations'
import { getTerminalContent } from '../terminal/layout/terminal-pane-identity'
import {
  configureGoldenStubAgent,
  getGoldenStubAgentLaunchEnv,
  GOLDEN_STUB_EXIT_MARKER,
  GOLDEN_STUB_READY_MARKER
} from './golden-stub-agent'

test.use({
  dismissOnboarding: false,
  seedTestRepo: false,
  launchEnv: getGoldenStubAgentLaunchEnv(),
  screenshot: 'off',
  trace: { mode: 'retain-on-failure', screenshots: false, snapshots: false }
})

async function completeOnboarding(page: Page): Promise<void> {
  const footer = page.locator('[data-onboarding-modal] footer')
  const heading = page.locator('[data-onboarding-modal]').getByRole('heading').first()
  for (let step = 0; step < 5; step += 1) {
    const title = await heading.innerText()
    await footer.getByRole('button', { name: /^Continue\b/ }).click()
    if (/Set up notifications/i.test(title)) {
      break
    }
    await expect(heading).not.toHaveText(title)
  }
  await expect(page.locator('[data-onboarding-overlay]')).toHaveCount(0)
  await expect(page.getByRole('dialog', { name: /Add a project/i })).toHaveCount(0)
}

async function assertSettingsBoundary(page: Page): Promise<void> {
  const { before, after, consent } = await page.evaluate(async () => {
    const before = (await window.api.settings.get()).telemetry!
    const after = await window.api.settings.set({
      telemetry: {
        ...before,
        installId: 'renderer',
        optedIn: false,
        onboardingAgentSurfaceCohort: 'control'
      },
      theme: 'dark'
    })
    await window.api.telemetrySetOptIn(false)
    return { before, after, consent: (await window.api.settings.get()).telemetry }
  })
  expect(after.theme).toBe('dark')
  expect(after.telemetry).toEqual(before)
  expect(consent).toMatchObject({
    installId: before.installId,
    onboardingAgentSurfaceCohort: 'treatment',
    optedIn: false
  })
}

async function assertHydrationGuard(page: Page): Promise<void> {
  const before = await page.evaluate(() => window.api.onboarding.get())
  await page.keyboard.press('Escape')
  const skip = page
    .getByRole('dialog', { name: 'Skip onboarding?' })
    .getByRole('button', { name: 'Skip', exact: true })
  await expect(skip).toBeVisible()
  await skip.evaluate((button) => {
    window.__store!.setState({ settings: null })
    // Click before React can unmount the confirmation.
    if (button instanceof HTMLButtonElement) {
      button.click()
    }
  })
  await expect(page.getByRole('button', { name: 'Retry' })).toBeVisible()
  await expect(skip).toHaveCount(0)
  await page.keyboard.press('Escape')
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter')
  expect(await page.evaluate(() => window.api.onboarding.get())).toEqual(before)
  await page.getByRole('button', { name: 'Retry' }).click()
  await expect(
    page.locator('[data-onboarding-modal]').getByRole('radio', { name: /^Chat\b/ })
  ).toBeVisible()
}

async function assertBoundaryRetryGuard(page: Page): Promise<void> {
  const before = await page.evaluate(() => window.api.onboarding.get())
  await expect
    .poll(() => page.evaluate(() => Boolean(window.__store!.getState().activeMantaProfileId)))
    .toBe(true)
  const profileId = await page.evaluate(() => window.__store!.getState().activeMantaProfileId)
  await expect
    .poll(() => page.evaluate(() => Boolean(window.__store!.getState().preflightStatus)))
    .toBe(true)
  await page.evaluate(() => {
    const store = window.__store!
    store.setState(({ preflightStatus }) => ({
      preflightStatus: {
        ...preflightStatus!,
        get gh() {
          // Other surfaces read the same status. Inject the failure only inside the lazy onboarding chunk.
          if (new Error('Locate the onboarding renderer').stack?.includes('OnboardingFlow')) {
            throw new Error('Isolated onboarding render failure')
          }
          return preflightStatus!.gh
        }
      }
    }))
  })
  const boundary = page
    .getByRole('alert', { includeHidden: true })
    .filter({ hasText: 'Onboarding hit an error.' })
  await expect(boundary).toBeVisible()
  await page.getByRole('button', { name: 'Don’t send', exact: true }).click()
  await page.evaluate(() => window.__store!.setState({ settings: null, preflightStatus: null }))
  await boundary.getByRole('button', { name: 'Retry', exact: true }).click()

  const settingsError = page.getByText('Could not load your settings.', { exact: true })
  const progress = page.getByRole('button', { name: /^Go to onboarding step/ })
  await expect(settingsError).toBeVisible()
  await expect(progress).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Set up later', exact: true })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter')
  await expect(
    page
      .getByRole('dialog', { name: 'Skip onboarding?' })
      .getByRole('button', { name: 'Skip', exact: true })
  ).toHaveCount(0)
  expect(await page.evaluate(() => window.api.onboarding.get())).toEqual(before)

  await page.evaluate(() => window.__store!.setState({ activeMantaProfileId: 'other-test-profile' }))
  await expect(page.getByText('Pick where new agents open.', { exact: true })).toBeVisible()
  await page.evaluate(
    (activeMantaProfileId) => window.__store!.setState({ activeMantaProfileId }),
    profileId
  )
  await expect(settingsError).toBeVisible()
  await page.getByRole('button', { name: 'Retry', exact: true }).click()
  await expect(
    page.locator('[data-onboarding-modal]').getByRole('radio', { name: /^Chat\b/ })
  ).toHaveAttribute('aria-checked', 'true')
}

async function assertPreferenceWriteFailure(page: Page): Promise<void> {
  const onboarding = await page.evaluate(() => window.api.onboarding.get())
  await page.evaluate(() => {
    const store = window.__store!
    const { updateSettingsOrThrow } = store.getState()
    store.setState({
      updateSettingsOrThrow: async (updates, onAcknowledged) => {
        if (updates.agentDefaultSurface === 'chat') {
          store.setState({ updateSettingsOrThrow })
          throw new Error('Isolated test preference write failure')
        }
        await updateSettingsOrThrow(updates, onAcknowledged)
      }
    })
  })
  await page.getByRole('button', { name: 'Set up later' }).click()
  await expect(page.getByText('Could not save progress', { exact: true })).toBeVisible()
  await expect(
    page.locator('[data-onboarding-modal]').getByRole('radio', { name: /^Chat\b/ })
  ).toHaveAttribute('aria-checked', 'true')
  expect(await page.evaluate(() => window.api.onboarding.get())).toEqual(onboarding)
}

async function assertLiveHomeTerminal(electronApp: ElectronApplication, mantaPage: Page) {
  const homePath = await electronApp.evaluate(({ app }) => app.getPath('home'))
  await waitForActiveWorktree(mantaPage)
  await ensureTerminalVisible(mantaPage, 30_000)
  await waitForActiveTerminalManager(mantaPage, 30_000)
  const ptyId = await waitForActivePanePtyId(mantaPage, 30_000)
  await expect.poll(() => mantaPage.evaluate((id) => window.api.pty.hasPty(id), ptyId)).toBe(true)
  await waitForTerminalOutput(mantaPage, GOLDEN_STUB_READY_MARKER, 30_000)
  await focusActiveTerminalInput(mantaPage)
  await mantaPage.keyboard.type('exit')
  await mantaPage.keyboard.press('Enter')
  await waitForTerminalOutput(mantaPage, GOLDEN_STUB_EXIT_MARKER, 30_000)

  const marker = `manta-e2e-fresh-${Date.now()}`
  await focusActiveTerminalInput(mantaPage)
  await mantaPage.keyboard.type(`echo ${marker}`)
  await mantaPage.keyboard.press('Enter')
  await expect
    .poll(async () => (await getTerminalContent(mantaPage)).split(marker).length - 1, {
      message: 'marker should appear in both the echoed command and command output'
    })
    .toBeGreaterThanOrEqual(2)

  const begin = `manta-cwd-begin-${Date.now()}`
  const end = `manta-cwd-end-${Date.now()}`
  const normalizePath = (value: string): string => {
    const normalized = value.trim().replaceAll('\\', '/')
    const withoutTrailingSeparator =
      normalized.length > 1 ? normalized.replace(/\/+$/, '') : normalized
    return process.platform === 'win32'
      ? withoutTrailingSeparator.toLowerCase()
      : withoutTrailingSeparator
  }
  await focusActiveTerminalInput(mantaPage)
  await mantaPage.keyboard.type(`echo "${begin}$(pwd)${end}"`)
  await mantaPage.keyboard.press('Enter')
  await expect
    .poll(
      async () => {
        const content = await getTerminalContent(mantaPage)
        return [...content.matchAll(new RegExp(`${begin}(.*?)${end}`, 'gs'))].map((match) =>
          normalizePath(match[1].replace(/[\r\n]/g, ''))
        )
      },
      { message: 'fresh terminal should start in the Home project' }
    )
    .toContain(normalizePath(join(homePath, 'manta', 'projects', 'Home')))
}

for (const arm of ['control', 'treatment'] as const) {
  test.describe(arm, () => {
    test.use({ mantaAppExtraEnv: { MANTA_E2E_ONBOARDING_AGENT_SURFACE_ARM: arm } })

    test('fresh profile opens a live Home terminal @golden', async ({ electronApp, mantaPage }) => {
      await waitForSessionReady(mantaPage)
      const modal = mantaPage.locator('[data-onboarding-modal]')
      const title = modal.getByRole('heading', { name: 'How do you want to work with agents?' })
      await expect(title).toBeVisible({ timeout: 30_000 })
      await expect(modal.getByText('Pick where new agents open.', { exact: true })).toBeVisible()
      const telemetry = await mantaPage.evaluate(
        async () => (await window.api.settings.get()).telemetry
      )
      expect(telemetry?.onboardingAgentSurfaceCohort).toBe(arm)
      const chat = modal.getByRole('radio', { name: /^Chat\b/ })
      await expect(chat).toHaveAttribute('aria-checked', 'true')
      const surfaceBefore = await mantaPage.evaluate(
        async () => (await window.api.settings.get()).agentDefaultSurface
      )
      if (arm === 'treatment') {
        await assertHydrationGuard(mantaPage)
        await assertBoundaryRetryGuard(mantaPage)
        // One radio group: arrows move and select, and Tab leaves the group.
        const terminal = modal.getByRole('radio', { name: /^Terminal\b/ })
        await chat.focus()
        // Held until checked, like a real keypress: Radix moves roving focus a tick later and selects
        // only while the arrow is still down.
        await mantaPage.keyboard.down('ArrowRight')
        await expect(terminal).toBeFocused()
        await expect(terminal).toHaveAttribute('aria-checked', 'true')
        await mantaPage.keyboard.up('ArrowRight')
        await mantaPage.keyboard.down('ArrowLeft')
        await expect(chat).toBeFocused()
        await expect(chat).toHaveAttribute('aria-checked', 'true')
        await mantaPage.keyboard.up('ArrowLeft')
        await mantaPage.keyboard.press('Tab')
        await expect(modal.getByRole('button', { name: 'Set up later' })).toBeFocused()
        await mantaPage.keyboard.press('Tab')
        await expect(modal.getByRole('button', { name: /^Continue\b/ })).toBeFocused()
        await assertPreferenceWriteFailure(mantaPage)
        await chooseOnboardingAgentSurface(mantaPage, 'chat')
        expect(
          await mantaPage.evaluate(async () => (await window.api.settings.get()).agentDefaultSurface)
        ).toBe(surfaceBefore)
        // Jumping back keeps focus on the step bar.
        const surfaceStep = modal.getByRole('button', {
          name: /^Go to onboarding step \d+: Chat or Terminal$/
        })
        await surfaceStep.focus()
        await mantaPage.keyboard.press('Enter')
        await expect(title).toBeVisible()
        await expect(surfaceStep).toBeFocused()
      }
      await chooseOnboardingAgentSurface(mantaPage)
      expect(
        await mantaPage.evaluate(async () => (await window.api.settings.get()).agentDefaultSurface)
      ).toBe(surfaceBefore)
      await configureGoldenStubAgent(mantaPage)
      await modal.getByRole('button', { name: /^Codex\b/ }).click()
      await completeOnboarding(mantaPage)
      await assertLiveHomeTerminal(electronApp, mantaPage)
      if (arm === 'treatment') {
        await assertSettingsBoundary(mantaPage)
      }
    })
  })
}
