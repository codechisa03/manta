import { FISH_CWD_REPORT_BLOCK } from '../../../shared/shell/fish-cwd-report'
import { MANTA_CLI_FISH_PATH_RESTORE } from '../../../shared/shell/launch/manta-cli-shell-path'
import { SHELL_STARTUP_FEATURE_ENV } from './shell-startup-features'
import { POSIX_SHELL_STARTUP_COMMAND_ENV } from './posix-shell-startup-command'

export const ZSH_WRAPPER_DIR_MARKER_FILE = '.manta-shell-wrapper'

export const ZSH_WRAPPER_DIR_MARKER_CONTENT = `# Manta-generated zsh startup wrapper directory.
# Its presence is how Manta recognises its own wrapper dir instead of treating it
# as the user's ZDOTDIR. Do not edit; the whole directory is regenerated.
`

// Consume feature env before user config so children cannot inherit the selection.
export const ZSH_FEATURE_CHANNEL_BLOCK = `builtin typeset -ga _manta_shell_features
_manta_shell_features=(\${(s:,:)\${${SHELL_STARTUP_FEATURE_ENV}:-}})
builtin unset ${SHELL_STARTUP_FEATURE_ENV}
# Consume now: user config can drop the deferred hook, leaving exported history state to leak into children.
builtin typeset -g _manta_histfile="\${MANTA_HISTFILE:-}"
builtin unset MANTA_HISTFILE
__manta_has_feature() { (( \${_manta_shell_features[(Ie)$1]} )) }`

export const BASH_FEATURE_CHANNEL_BLOCK = `_manta_shell_features=",\${${SHELL_STARTUP_FEATURE_ENV}:-},"
builtin unset ${SHELL_STARTUP_FEATURE_ENV}
__manta_has_feature() { [[ "$_manta_shell_features" == *",$1,"* ]]; }`

export const SHELL_STARTUP_IDENTITY_MARKER_BLOCK = `__manta_has_feature identity && printf "\\033]777;manta-shell-start:%s\\007" "$$"`

// Restore and consume ZDOTDIR before user startup files; reject stale Manta wrapper paths.
export const ZSH_ZDOTDIR_HANDBACK_BLOCK = `__manta_usable_zdotdir() {
  [[ -n "\${1:-}" ]] || return 1
  [[ "$1" != */shell-ready/zsh ]] || return 1
  [[ ! -f "$1/${ZSH_WRAPPER_DIR_MARKER_FILE}" ]] || return 1
  [[ -d "$1" ]]
}
if __manta_usable_zdotdir "\${MANTA_ORIG_ZDOTDIR:-}"; then
  builtin export ZDOTDIR="$MANTA_ORIG_ZDOTDIR"
else
  builtin unset ZDOTDIR
fi
builtin unset MANTA_ORIG_ZDOTDIR MANTA_ZSHENV_SOURCE_DIR
builtin unfunction __manta_usable_zdotdir`

// Parse registration before user code can switch emulation; source at top level to preserve scope.
export const ZSH_USER_ZSHENV_SOURCE_BLOCK = `{
  builtin typeset _manta_user_zshenv="\${ZDOTDIR-$HOME}/.zshenv"
  [[ ! -r "$_manta_user_zshenv" ]] || builtin source -- "$_manta_user_zshenv"
} always {
  builtin unset _manta_user_zshenv
  if (( ! $+_manta_deferred_init_done )); then
    builtin typeset -ag precmd_functions
    (( \${precmd_functions[(Ie)__manta_deferred_init]} )) || precmd_functions+=(__manta_deferred_init)
    __manta_arm_deferred_line_init
  fi
}`

// zle-line-init runs after line editing starts; emit before user hooks can fail and suppress readiness.
export function getZshShellReadyMarkerRegistrationBlock(
  escapedMarker: string,
  supportsStartupCommand = false
): string {
  // Emit the shell-ready marker once on the first prompt so subsequent redraws stay clean.
  const markerBlock = `  if [[ "\${__manta_emit_ready_marker-1}" == 1 ]]; then
    builtin typeset -g __manta_emit_ready_marker=0
    printf "${escapedMarker}"
  fi`
  const startupCommandBlock = supportsStartupCommand
    ? `
  if (( \${+${POSIX_SHELL_STARTUP_COMMAND_ENV}} )); then
    BUFFER="\$${POSIX_SHELL_STARTUP_COMMAND_ENV}"
    CURSOR=\${#BUFFER}
    builtin unset ${POSIX_SHELL_STARTUP_COMMAND_ENV}
    zle accept-line
  fi`
    : ''
  return `# Preserve the original user widget across re-sourcing; builtin/completion widgets cannot chain as plain functions.
if [[ "\${widgets[zle-line-init]:-}" == "user:__manta_prompt_mark" ]]; then
  :
elif (( \${+widgets[zle-line-init]} )) && [[ "\${widgets[zle-line-init]}" == user:* ]]; then
  __manta_prev_line_init_fn="\${widgets[zle-line-init]#user:}"
else
  __manta_prev_line_init_fn=""
fi
__manta_prompt_mark() {
${markerBlock}
  # Call as a function so $WIDGET remains zle-line-init for add-zle-hook-widget dispatchers.
  if [[ -n "\${__manta_prev_line_init_fn:-}" ]]; then
    "\${__manta_prev_line_init_fn}" "$@"
  fi${startupCommandBlock}
}
zle -N zle-line-init __manta_prompt_mark`.replace(/\n\n}\n$/, '\n}\n')
}

// fish_prompt runs after config but before bracketed-paste mode; PostReadyFlushGate covers that gap.
export function getFishShellReadyInitCommand(
  escapedMarker: string,
  emitReadyMarker = true,
  supportsStartupCommand = false
): string {
  const readyMarkerBlock = emitReadyMarker ? `  builtin printf "${escapedMarker}"\n` : ''
  const startupCommandBlock = supportsStartupCommand
    ? `  if set -q ${POSIX_SHELL_STARTUP_COMMAND_ENV}
    set -l __manta_command "\$${POSIX_SHELL_STARTUP_COMMAND_ENV}"
    set -e ${POSIX_SHELL_STARTUP_COMMAND_ENV}
    builtin printf '%s\\n' "$__manta_command"
    eval "$__manta_command"
    return $status
  end\n`
    : ''
  const pathRestoreBlock = MANTA_CLI_FISH_PATH_RESTORE.split('\n')
    .map((line) => (line ? `  ${line}` : line))
    .join('\n')
  return `${FISH_CWD_REPORT_BLOCK}
function __manta_shell_ready_marker --on-event fish_prompt
  functions -e __manta_shell_ready_marker
${pathRestoreBlock}
${readyMarkerBlock}${startupCommandBlock}end`
}
