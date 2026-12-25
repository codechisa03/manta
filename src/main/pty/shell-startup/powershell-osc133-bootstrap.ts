import { getPowerShellOmpShellWrapper } from './omp-shell-wrapper'
import { MANAGED_DATA_ACCOUNT_POWERSHELL_RESTORE } from '../../../shared/shell/launch/agents/managed-data-account-shell'
import { getPowerShellAgentWrappers } from '../../../shared/shell/launch/agents/powershell-agent-wrappers'

// Inline scripts work under Restricted/AllSigned policies that block dot-sourced files.
// EncodedCommand preserves quoting for appended cwd/startup commands; AMSI and script logging still decode it.
const POWERSHELL_OSC133_BOOTSTRAP = `# Manta OSC 133 shell integration for PowerShell.
# Profiles have already loaded normally by the time -EncodedCommand runs.
# Restore managed ownership before the shell-integration compatibility guard.
if ($env:MANTA_OPENCODE_CONFIG_DIR) { $env:OPENCODE_CONFIG_DIR = $env:MANTA_OPENCODE_CONFIG_DIR }
${MANAGED_DATA_ACCOUNT_POWERSHELL_RESTORE}
if ($env:MANTA_MIMOCODE_CONFIG_DIR) { $env:MIMOCODE_CONFIG_DIR = $env:MANTA_MIMOCODE_CONFIG_DIR }
if ($env:MANTA_CODEX_HOME) { $env:CODEX_HOME = $env:MANTA_CODEX_HOME }

if ($ExecutionContext.SessionState.LanguageMode -eq "FullLanguage" -and
    ((-not (Test-Path variable:global:__MantaOsc133State)) -or
     $null -eq $Global:__MantaOsc133State.OriginalPrompt)) {
    # Wrap the user's final prompt/readline state; do not source profiles here.

    # Preserve Windows CJK output by keeping ConPTY on UTF-8 without bypassing
    # profile loading or execution-policy checks.
    try {
        [Console]::OutputEncoding = [Text.UTF8Encoding]::new()
        [Console]::InputEncoding = [Text.UTF8Encoding]::new()
        $OutputEncoding = [Console]::OutputEncoding
    } catch { Write-Error $_ -ea Continue }

${getPowerShellOmpShellWrapper()}
${getPowerShellAgentWrappers()}

    $Global:__MantaOsc133State = @{
        OriginalPrompt = $function:prompt
        OriginalReadLine = $function:PSConsoleHostReadLine
        HasSeenPrompt = $false
        HasPSReadLine = $null -ne (Get-Module -Name PSReadLine)
        Esc = [char]27
        Bel = [char]7
    }

    function Global:prompt {
        # Capture FIRST; any other expression can clobber PowerShell's success bit.
        $fakeExitCode = [int](!$global:?)
        Set-StrictMode -Off
        $mantaOsc = $Global:__MantaOsc133State
        $result = ""

        if ($PWD.Provider.Name -eq 'FileSystem') {
            $cwdPath = $PWD.ProviderPath
            if ([IO.Path]::DirectorySeparatorChar -eq [char]92) {
                $cwdPath = $cwdPath.Replace([char]92, [char]47)
                $cwdPath = $cwdPath -replace '^//[?.]/UNC/', '//' -replace '^//[?.]/(?=[A-Za-z]:/)', ''
            }
            if ($cwdPath -match '^[A-Za-z]:/') { $cwdPath = '/' + $cwdPath }
            $cwdPath = ($cwdPath.Split('/') | ForEach-Object { [Uri]::EscapeDataString($_) }) -join '/'
            $result += "$($mantaOsc.Esc)]7;file://localhost$cwdPath$($mantaOsc.Bel)"
        }

        # Emit D from prompt, not readline state. Some profile setups bypass
        # PSConsoleHostReadLine; the consumer only needs completion.
        if ($mantaOsc.HasSeenPrompt) {
            $result += "$($mantaOsc.Esc)]133;D;$fakeExitCode$($mantaOsc.Bel)"
        }
        $mantaOsc.HasSeenPrompt = $true

        $result += "$($mantaOsc.Esc)]133;A$($mantaOsc.Bel)"
        # Preserve the previous success/failure value for prompts that inspect it.
        if ($fakeExitCode -ne 0) { Write-Error "failure" -ea ignore }
        $result += $mantaOsc.OriginalPrompt.Invoke()
        $result += "$($mantaOsc.Esc)]133;B$($mantaOsc.Bel)"
        $result
    }

    # Local ConPTY delivers real Alt+Left/Right (#29177) and maps Shift+Enter's ESC+CR to Alt+Enter; mirror missing chords.
    if ($Global:__MantaOsc133State.HasPSReadLine) {
        & {
            $bound = Get-PSReadLineKeyHandler -Bound -ea 0
            foreach ($pair in ('Alt+LeftArrow', 'Alt+b'), ('Alt+RightArrow', 'Alt+f'), ('Alt+Enter', 'Shift+Enter')) {
                $source = $bound | Where-Object Key -ceq $pair[1] | Select-Object -First 1
                if ($source -and -not ($bound | Where-Object Key -eq $pair[0])) {
                    try { Set-PSReadLineKeyHandler -Chord $pair[0] -Function $source.Function } catch {}
                }
            }
        }
    }

    if ($Global:__MantaOsc133State.HasPSReadLine -and
        $null -ne $Global:__MantaOsc133State.OriginalReadLine) {
        function Global:PSConsoleHostReadLine {
            # Invoke FIRST; an assignment before it resets the $? that PSReadLine reports to predictors.
            $commandLine = $Global:__MantaOsc133State.OriginalReadLine.Invoke()
            [Console]::Write("$($Global:__MantaOsc133State.Esc)]133;C$($Global:__MantaOsc133State.Bel)")
            return $commandLine
        }
    }
}
`

// Strip comments, blank lines, indentation and line breaks inside braces to leave command-line space for appended startup commands (no multi-line strings).
const POWERSHELL_OSC133_BOOTSTRAP_PAYLOAD = POWERSHELL_OSC133_BOOTSTRAP.replace(
  /^[ \t]*(?:#.*)?\n/gm,
  ''
)
  .replace(/^[ \t]+/gm, '')
  .replace(/(?<=\{)\n|\n(?=\})/g, '')

export function getPowerShellOsc133Bootstrap(): string {
  return POWERSHELL_OSC133_BOOTSTRAP_PAYLOAD
}

// Startup commands run before the first prompt, which suppresses 133;D; mark them like typed commands.
export function getPowerShellOsc133StartupCommandMark(): string {
  return 'if (Test-Path variable:global:__MantaOsc133State) { [Console]::Write("$([char]27)]133;C$([char]7)"); $Global:__MantaOsc133State.HasSeenPrompt = $true }'
}

export function isPowerShellExecutableName(shellName: string): boolean {
  const normalized = shellName.toLowerCase()
  return (
    normalized === 'pwsh' ||
    normalized === 'pwsh.exe' ||
    normalized === 'powershell' ||
    normalized === 'powershell.exe'
  )
}
